package llmadmit

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"sync"

	"nicetools/backend/internal/tools/llmadmit/k3"
	"nicetools/backend/internal/tools/llmadmit/suite"
)

type qualityRating struct {
	Selection                caseCounts `json:"selection"`
	Gates                    caseCounts `json:"gates"`
	ScopeTotal               int        `json:"scope_total"`
	APlusWithheld            bool       `json:"a_plus_withheld,omitempty"`
	CacheFailures            []string   `json:"cache_failures,omitempty"`
	LowCacheObservations     []string   `json:"low_cache_observations,omitempty"`
	Scope                    string     `json:"scope"`
	Inconclusive             int        `json:"inconclusive"`
	Observation              int        `json:"observation"`
	Unexecuted               int        `json:"unexecuted"`
	Exempt                   int        `json:"exempt"`
	CriticalFailures         []string   `json:"critical_failures,omitempty"`
	PerformanceFailures      []string   `json:"performance_failures,omitempty"`
	BenchmarkRequestFailures []string   `json:"benchmark_request_failures,omitempty"`
	OriginalGrade            string     `json:"original_grade,omitempty"`
	HistoricalReview         bool       `json:"historical_review,omitempty"`
	Limitation               string     `json:"limitation,omitempty"`
}

type caseCounts struct {
	Total        int `json:"total"`
	Executed     int `json:"executed"`
	Passed       int `json:"passed"`
	Failed       int `json:"failed"`
	Inconclusive int `json:"inconclusive"`
	Observation  int `json:"observation"`
	Unexecuted   int `json:"unexecuted"`
	Exempt       int `json:"exempt"`
}

func isAutomaticGate(row CaseResult) bool {
	return row.Group == suite.GroupGate || normalizeLevel(row.Level) == "gate"
}

func (c *caseCounts) add(status string) {
	c.Total++
	switch status {
	case suite.StatusPassed:
		c.Passed++
	case suite.StatusFailed:
		c.Failed++
	case "inconclusive":
		c.Inconclusive++
	case "observation":
		c.Observation++
	case suite.StatusExempt:
		c.Exempt++
	default:
		c.Unexecuted++
	}
	c.Executed = c.Passed + c.Failed + c.Inconclusive + c.Observation
}

// reconcileRunRows fills old missing selections for display without changing stored evidence.
func reconcileRunRows(run Run, rows []CaseResult) []CaseResult {
	out := make([]CaseResult, 0, len(rows))
	seen := make(map[string]int, len(rows))
	wanted := make(map[string]bool)
	for _, id := range strings.Split(run.CaseIDs, ",") {
		if id = strings.TrimSpace(id); id != "" {
			wanted[id] = true
		}
	}
	for _, row := range rows {
		if len(wanted) != 0 && !wanted[row.CaseID] && !isAutomaticGate(row) {
			continue
		}
		if i, ok := seen[row.CaseID]; ok {
			if row.FinishedAt != nil && out[i].FinishedAt == nil {
				out[i] = row
			}
			continue
		}
		seen[row.CaseID] = len(out)
		out = append(out, row)
	}
	for _, id := range strings.Split(run.CaseIDs, ",") {
		id = strings.TrimSpace(id)
		if _, ok := seen[id]; id == "" || ok {
			continue
		}
		seen[id] = len(out)
		out = append(out, CaseResult{RunID: run.ID, CaseID: id, Name: id, Seq: len(out) + 1,
			Status: suite.StatusPending, Summary: "已勾选，未留存执行结果"})
	}
	return out
}

func (q qualityRating) notes() []string {
	lines := []string{"评分范围 · " + q.Scope}
	if q.Limitation != "" {
		lines = append(lines, q.Limitation)
	}
	if len(q.CriticalFailures) > 0 {
		lines = append(lines, "必过项失败 · "+strings.Join(q.CriticalFailures, "、"))
	}
	if len(q.PerformanceFailures) > 0 {
		lines = append(lines, "性能不达标 · "+strings.Join(q.PerformanceFailures, "、"))
	}
	if len(q.BenchmarkRequestFailures) > 0 {
		lines = append(lines, "性能校准请求失败 · "+strings.Join(q.BenchmarkRequestFailures, "、"))
	}
	if len(q.CacheFailures) > 0 {
		lines = append(lines, "缓存判据未通过 · "+strings.Join(q.CacheFailures, "、"))
	}
	if len(q.LowCacheObservations) > 0 {
		lines = append(lines, "性能档缓存命中偏低（观察） · "+strings.Join(q.LowCacheObservations, "、"))
	}
	if q.APlusWithheld {
		lines = append(lines, "存在关键异常，暂不授予 A+")
	}
	if q.HistoricalReview {
		lines = append(lines, "历史只读复核 · 原评级 "+q.OriginalGrade+"，按留档证据重算。TTFT P95 在原始样本齐全时重新计算")
	}
	return lines
}

var defaultRatingScope = sync.OnceValue(func() map[string][]string {
	out := map[string][]string{}
	for _, standard := range Suites() {
		for _, cs := range standard.Cases {
			if !cs.DefaultSkip {
				out[standard.ID] = append(out[standard.ID], cs.ID)
			}
		}
	}
	return out
})

func ratingScope(run Run, rows []CaseResult) string {
	ids := map[string]bool{}
	nonGate := 0
	for _, row := range rows {
		ids[row.CaseID] = true
		if normalizeLevel(row.Level) != "gate" && row.Group != suite.GroupGate {
			nonGate++
		}
	}
	if run.SourceRunID != "" {
		if nonGate == 1 {
			return "单项复测"
		}
		return "局部复测"
	}
	for _, id := range defaultRatingScope()[run.Suite] {
		if !ids[id] {
			return "局部测试"
		}
	}
	if run.Preset == "" && len(defaultRatingScope()[run.Suite]) > 0 {
		return "完整准入"
	}
	return "局部测试"
}

func qualityMetrics(raw string) map[string]any {
	var metrics map[string]any
	_ = json.Unmarshal([]byte(raw), &metrics)
	return metrics
}

func admissionObservation(row CaseResult) bool {
	flag, _ := qualityMetrics(row.Metrics)["admission_observation"].(bool)
	return flag
}

// Admission summaries keep the standard's original interpretation of Pro
// observations separate from the observed result used for the numeric score.
func admissionSummary(rows []CaseResult) summary {
	view := append([]CaseResult(nil), rows...)
	for i := range view {
		if view[i].Status == suite.StatusFailed && admissionObservation(view[i]) {
			view[i].Status = suite.StatusSkipped
		}
	}
	return buildSummary(view)
}

func failedBenchmarkCalibration(row CaseResult) bool {
	if strings.Contains(row.Summary, "输入校准请求失败：") {
		return true
	}
	if !strings.Contains(row.Summary, "输入校准失败") {
		return false
	}
	var defects []suite.Defect
	_ = json.Unmarshal([]byte(row.Defects), &defects)
	reasons := []string{row.Summary}
	for _, defect := range defects {
		if defect.Expect == "可用 token 校准" {
			reasons = append(reasons, defect.Actual)
		}
	}
	for _, reason := range reasons {
		_, detail, ok := strings.Cut(reason, "校准请求失败: HTTP ")
		fields := strings.Fields(detail)
		if !ok || len(fields) == 0 {
			continue
		}
		code, err := strconv.Atoi(fields[0])
		if err == nil && (code >= 400 || code == 0 && (strings.Contains(detail, "deadline exceeded") || strings.Contains(detail, "timeout"))) {
			return true
		}
	}
	return false
}

func reviewCase(run Run, row CaseResult) (string, bool) {
	metrics := qualityMetrics(row.Metrics)
	if row.Group == suite.GroupLatency && row.Status == suite.StatusSkipped && strings.Contains(row.Summary, "输入校准失败") {
		if failedBenchmarkCalibration(row) {
			return suite.StatusFailed, true
		}
		return "inconclusive", true
	}
	if row.Group == suite.GroupLatency && row.Status == suite.StatusSkipped &&
		k3.IsProSuite(run.Suite) && strings.HasPrefix(row.Summary, "观察：") {
		if status, reviewed := k3.ReviewArchivedBenchmark(metrics); reviewed {
			if status == suite.StatusSkipped {
				return "inconclusive", true
			}
			return status, true
		}
	}
	if k3.IsProSuite(run.Suite) && row.Status == suite.StatusSkipped && row.EvidenceSHA != "" && row.HTTPStatus == 200 {
		switch row.CaseID {
		case "M-24":
			if row.Summary == "观察：闲聊未误触发工具" {
				return suite.StatusPassed, true
			}
			if row.Summary == "观察：闲聊误触发工具" {
				return suite.StatusFailed, true
			}
		case "M-B4":
			multi, _ := metrics["multiturn_hit_rate_percent"].(float64)
			suffix, _ := metrics["suffix_hit_rate_percent"].(float64)
			if row.Summary == "观察：多轮/后缀两场景覆盖率均 ≥80%" && multi >= 80 && suffix >= 80 {
				return suite.StatusPassed, true
			}
		}
	}
	return row.Status, false
}

var (
	noEvidenceHash    = sha256Of("null")
	emptyEvidenceHash = sha256Of("[]")
)

func scoreRun(run *Run, rows []CaseResult) summary {
	q := &qualityRating{Scope: ratingScope(*run, rows)}
	original := buildSummary(rows)
	projected := append([]CaseResult(nil), rows...)
	for i := range rows {
		row := &rows[i]
		status, reviewed := reviewCase(*run, *row)
		if row.Status == suite.StatusSkipped && run.Suite == k3.ProV22SuiteID && k3.CustomerEvidenceCase(row.CaseID) {
			if result, reason := k3.RateArchivedCustomerEvidence(row.CaseID, row.Evidence); result != "" {
				status, reviewed = result, true
				row.ReviewReason = reason
			}
		}
		if row.Status == suite.StatusSkipped && k3.IsProSuite(run.Suite) &&
			(row.CaseID == "M-B3" || row.CaseID == "M-B4") &&
			strings.Contains(row.Summary, "前缀构造失败: 校准请求失败: HTTP ") {
			status, reviewed = "inconclusive", true
			row.ReviewReason = "前缀校准请求失败，未进入缓存测量阶段，无法判断命中率或存活时间"
		}
		if reviewed {
			q.HistoricalReview = true
			row.ScoreStatus = status
			projected[i].Status = status
		}
		switch status {
		case suite.StatusSkipped:
			hasEvidence := row.HTTPStatus != 0 || (len(row.EvidenceSHA) == 64 &&
				row.EvidenceSHA != noEvidenceHash && row.EvidenceSHA != emptyEvidenceHash)
			if hasEvidence && row.Summary != "任务已结束，未执行" && diagnosticAssessment(row.Status, []byte(row.Metrics)) == "" {
				// Older diagnostic probes kept request evidence without marking the assessment.
				row.ScoreStatus = "observation"
				projected[i].Metrics = `{"assessment":"observation"}`
			}
		case "inconclusive":
			projected[i].Status = suite.StatusSkipped
			projected[i].Metrics = `{"assessment":"inconclusive"}`
		default:
			projected[i].Status = status
		}
		result := projected[i].Status
		if result == suite.StatusSkipped {
			result = diagnosticAssessment(result, []byte(projected[i].Metrics))
		}
		switch result {
		case suite.StatusPassed, suite.StatusFailed, suite.StatusExempt, "inconclusive", "observation":
		default:
			result = "unexecuted"
			projected[i].Status = suite.StatusSkipped
		}
		if row.Group == suite.GroupLatency {
			if rate, ok := numberMetric(qualityMetrics(row.Metrics), "cache_hit_rate_percent"); ok && rate < 80 {
				q.LowCacheObservations = append(q.LowCacheObservations, fmt.Sprintf("%s %.1f%%", row.CaseID, rate))
			}
		}
		if row.Group == suite.GroupCache && result == suite.StatusFailed {
			q.CacheFailures = append(q.CacheFailures, row.CaseID)
		}
		row.ResultStatus = result
		row.AutomaticGate = isAutomaticGate(*row)
		if row.AutomaticGate {
			q.Gates.add(result)
		} else {
			q.Selection.add(result)
		}
		if q.Scope == "单项复测" && row.AutomaticGate {
			projected[i].Status = ""
		}
		if status == suite.StatusFailed {
			switch normalizeLevel(row.Level) {
			case "P0", "P1":
				q.CriticalFailures = append(q.CriticalFailures, row.CaseID)
			}
			if row.Group == suite.GroupLatency {
				if failedBenchmarkCalibration(*row) {
					q.BenchmarkRequestFailures = append(q.BenchmarkRequestFailures, row.CaseID)
				} else {
					q.PerformanceFailures = append(q.PerformanceFailures, row.CaseID)
				}
			}
		}
	}
	s := buildSummary(projected)
	run.Passed, run.Assessed, _ = compliance(s)
	run.Failed = s.Failed
	q.ScopeTotal = q.Selection.Total + q.Gates.Total
	if q.Scope == "单项复测" {
		q.ScopeTotal = q.Selection.Total
	}
	_, _, run.PassRate = scopeRating(s, q)
	run.Grade = "—"
	if run.Assessed > 0 && q.ScopeTotal > 0 {
		run.Grade = gradeForRate(run.PassRate)
		if run.Grade == "A+" && (len(q.CriticalFailures)+len(q.PerformanceFailures)+len(q.BenchmarkRequestFailures)+len(q.CacheFailures) > 0) {
			q.APlusWithheld = true
			run.Grade = "—"
		}
	}
	if q.HistoricalReview {
		_, assessed, rate := compliance(original)
		q.OriginalGrade = "—"
		if assessed > 0 && run.SourceRunID == "" {
			q.OriginalGrade = gradeForRate(rate)
		}
	}
	q.Inconclusive = s.Inconclusive
	q.Observation = s.Observation
	q.Unexecuted = q.Selection.Unexecuted + q.Gates.Unexecuted
	q.Exempt = s.Exempt
	switch {
	case run.Verdict == "无效":
		run.Grade = "—"
		q.Limitation = "前置闸门未通过，综合评价无效"
	case len(q.CriticalFailures) > 0 && len(q.PerformanceFailures) > 0:
		q.Limitation = "存在必过项失败和性能不达标，评级仅为本次通过率"
	case len(q.CriticalFailures) > 0:
		q.Limitation = "存在必过项失败，评级仅为本次通过率"
	case len(q.PerformanceFailures) > 0:
		q.Limitation = "存在性能不达标，评级仅为本次通过率"
	case run.Status != "" && run.Status != runSucceeded && run.Status != runFailed:
		q.Limitation = "任务未完成，当前数据仅为阶段结果"
	case len(q.CacheFailures) > 0:
		q.Limitation = "存在缓存判据未通过，评级仅为本次范围通过率"
	case len(q.BenchmarkRequestFailures) > 0:
		q.Limitation = "存在性能校准请求失败，评级仅为本次通过率"
	case q.Inconclusive > 0:
		q.Limitation = "存在证据不足项，已计入本次范围但未计为通过"
	}
	run.Quality = q
	return s
}
