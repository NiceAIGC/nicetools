package llmadmit

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

func TestQualityUsesCatalogScopeAndKeepsAdmissionSeparate(t *testing.T) {
	for _, standard := range Suites() {
		if standard.ID != "k3-v1" && standard.ID != "k3.1-pro-v2.2" {
			continue
		}
		run := Run{Suite: standard.ID, Status: runSucceeded}
		var rows []CaseResult
		for _, c := range standard.Cases {
			if !c.DefaultSkip {
				rows = append(rows, CaseResult{CaseID: c.ID, Group: c.Group, Level: string(c.Level), Status: suite.StatusPassed})
			}
		}
		report := (&Module{}).buildReport(run, rows, true, "")
		if report.Grade != "A+" || report.Quality.Scope != "完整准入" || report.Summary.Passed != len(rows) {
			t.Fatalf("%s grade=%s scope=%s passed=%d", standard.ID, report.Grade, report.Quality.Scope, report.Summary.Passed)
		}
		t.Logf("%s 完整准入 %s %d/%d", standard.ID, report.Grade, report.Summary.Passed, len(rows))
	}
	run := Run{Suite: "k3.1-pro-v2.2", Status: runFailed, CaseIDs: "M-43,M-39,F-08"}
	rows := []CaseResult{
		{CaseID: "B-4K", Group: suite.GroupLatency, Level: "P2", Status: suite.StatusFailed, Metrics: "{\"admission_observation\":true}"},
		{CaseID: "B-12K", Group: suite.GroupLatency, Level: "P2", Status: suite.StatusPassed, Metrics: "{\"admission_observation\":true}"},
		{CaseID: "M-43", Group: suite.GroupFormat, Level: "P1", Status: suite.StatusFailed},
		{CaseID: "M-39", Group: suite.GroupFormat, Level: "P2", Status: suite.StatusSkipped, Metrics: "{\"assessment\":\"inconclusive\"}"},
		{CaseID: "F-08", Group: suite.GroupFormat, Level: "P2", Status: suite.StatusSkipped, HTTPStatus: 200, EvidenceSHA: sha256Of("diagnostic evidence")},
		{CaseID: "M-30", Group: suite.GroupFormat, Level: "P2", Status: suite.StatusExempt},
		{CaseID: "M-31", Group: suite.GroupFormat, Level: "P2", Status: suite.StatusSkipped},
		{CaseID: "M-27", Group: suite.GroupFormat, Level: "P2", Status: "pending"},
	}
	for i := 0; i < 44; i++ {
		rows = append(rows, CaseResult{CaseID: fmt.Sprint(i), Group: suite.GroupFormat, Level: "P2", Status: suite.StatusPassed})
	}
	s := scoreRun(&run, rows)
	if run.Grade != "B" || run.Quality.ScopeTotal != 52 || s.Passed != 45 || s.Failed != 2 || s.Inconclusive != 1 || admissionSummary(rows).Failed != 1 ||
		run.Quality.Observation != 1 || run.Quality.Unexecuted != 2 || run.Quality.Exempt != 1 ||
		strings.Join(run.Quality.CriticalFailures, ",") != "M-43" ||
		strings.Join(run.Quality.PerformanceFailures, ",") != "B-4K" || run.Quality.Limitation == "" {
		t.Fatalf("unexpected run %+v quality %+v summary %+v", run, run.Quality, s)
	}
	rep := (&Module{}).buildReport(run, rows, true, "")
	if rep.Environment.PresetName != "局部测试" {
		t.Fatalf("explicit case selection was presented as %q", rep.Environment.PresetName)
	}
	md := renderMarkdown(rep)
	for _, want := range []string{"必过项失败 · M-43", "性能不达标 · B-4K", "证据不足"} {
		if !strings.Contains(md, want) {
			t.Fatalf("Markdown missing %q", want)
		}
	}
	pdf, err := renderPDF(rep)
	if err != nil || !bytes.HasPrefix(pdf, []byte("%PDF")) {
		t.Fatalf("rendering shared report: %v", err)
	}
}

func TestQualityReadOnlyReplay(t *testing.T) {
	path := os.Getenv("NICETOOLS_SCORE_REPLAY")
	if path == "" {
		t.Skip("provide a sanitized read-only history extract to replay production reports")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var items []struct {
		Run  Run
		Rows []CaseResult
	}
	if err := json.Unmarshal(raw, &items); err != nil || len(items) != 2 {
		t.Fatalf("replay input: %v, %d reports", err, len(items))
	}
	for _, item := range items {
		run := item.Run
		stored := append([]CaseResult(nil), item.Rows...)
		s := scoreRun(&run, item.Rows)
		if !run.Quality.HistoricalReview || run.Quality.OriginalGrade != "A+" ||
			len(run.Quality.PerformanceFailures) == 0 || run.Quality.Limitation == "" {
			t.Fatalf("%s replay failed: %+v", run.ID, run.Quality)
		}
		switch run.ID {
		case "3cddc2213d04e085":
			if run.Grade != "B" || run.Quality.ScopeTotal != 47 || s.Passed != 40 || s.Failed != 4 || s.Inconclusive != 0 {
				t.Fatalf("unexpected historical replay: %+v", s)
			}
		case "6ffb7dcadce1b16c":
			if run.Grade != "D" || run.Quality.ScopeTotal != 74 || s.Passed != 50 || s.Failed != 6 || s.Inconclusive != 3 ||
				strings.Join(run.Quality.CriticalFailures, ",") != "M-B1" {
				t.Fatalf("unexpected historical replay: %+v %+v", s, run.Quality)
			}
		}
		for i, row := range item.Rows {
			old := stored[i]
			if row.Status != old.Status || row.Metrics != old.Metrics || row.Summary != old.Summary {
				t.Fatalf("%s %s modified original data", run.ID, row.CaseID)
			}
		}
		t.Logf("%s 原 %s 修正 %s %.2f%% %d/%d 证据不足 %d 范围 %s 必过 %v 性能 %v", run.ID, run.Quality.OriginalGrade, run.Grade, run.PassRate, s.Passed, run.Assessed, s.Inconclusive, run.Quality.Scope, run.Quality.CriticalFailures, run.Quality.PerformanceFailures)
	}
}

func TestPerformanceSummaryDoesNotPromoteMissingEvidence(t *testing.T) {
	zero := map[string]any{"minimum_samples": 6, "samples": 6, "success_rate_percent": 0.0, "target_success_rate_percent": 95, "ttft_p50_ms": 0, "target_ttft_p50_ms": 2500, "tpot_samples": 0}
	if _, exists := numberMetric(zero, "ttft_p50_ms"); exists || benchmarkReportAssessment(zero) != "failed" {
		t.Fatalf("zero valid streams must fail success SLA, with no latency statistic")
	}
	zero["success_rate_percent"] = 100.0
	delete(zero, "ttft_p50_ms")
	if benchmarkReportAssessment(zero) != "inconclusive" {
		t.Fatal("missing timing and usage must not pass")
	}
}

func TestReportKeepsCalibrationFailureWithoutTimingSamples(t *testing.T) {
	run := Run{Suite: "k3.1-pro-v2.2", Status: runSucceeded}
	rows := []CaseResult{{CaseID: "B-4K", Group: suite.GroupLatency, Level: "P2", Status: suite.StatusSkipped,
		Summary: "B-4K 输入校准失败：校准请求失败: HTTP 403 Forbidden"}}
	rep := (&Module{}).buildReport(run, rows, true, "")
	perf, _ := collectPerformance(rep.Cases)
	if rep.Summary.Failed != 1 || len(perf) != 1 || perf[0].status != suite.StatusFailed {
		t.Fatalf("historical HTTP failure missing: %+v %+v", rep.Summary, perf)
	}
	checks := performanceChecks(perf[0].metrics, perf[0].status)
	if len(checks) != 6 || checks[0].Actual != "无有效样本" || checks[0].Target != "≤ 2500 ms" {
		t.Fatalf("missing targets: %+v", checks)
	}
	md := renderMarkdown(rep)
	if !strings.Contains(md, "HTTP 403") || !strings.Contains(md, "性能 SLA 未达标") || !strings.Contains(md, "无有效样本") {
		t.Fatalf("performance Markdown omitted failure evidence or targets: %s", md)
	}
}

func TestArchivedCalibrationUsesRecordedDefect(t *testing.T) {
	run := Run{Suite: "k3.1-pro-v2.2"}
	row := CaseResult{CaseID: "B-4K", Group: suite.GroupLatency, Status: suite.StatusSkipped, Summary: "观察：B-4K 输入校准失败",
		Defects: `[{"expect":"可用 token 校准","actual":"校准请求失败: HTTP 0 context deadline exceeded"}]`}
	if status, _ := reviewCase(run, row); status != suite.StatusFailed {
		t.Fatalf("recorded timeout should be a request failure: %s", status)
	}
	row.Defects = `[{"expect":"可用 token 校准","actual":"校准请求失败: HTTP 200"}]`
	if status, _ := reviewCase(run, row); status != "inconclusive" {
		t.Fatalf("missing calibration usage should remain inconclusive: %s", status)
	}
}

func TestAPlusRequiresNoCriticalOrMeasuredFailures(t *testing.T) {
	for _, failing := range []CaseResult{
		{CaseID: "P1", Level: "P1", Group: suite.GroupFormat, Status: suite.StatusFailed},
		{CaseID: "B-4K", Level: "P2", Group: suite.GroupLatency, Status: suite.StatusFailed},
		{CaseID: "M-B4", Level: "P2", Group: suite.GroupCache, Status: suite.StatusFailed},
	} {
		var rows []CaseResult
		for i := 0; i < 99; i++ {
			rows = append(rows, CaseResult{CaseID: fmt.Sprint(i), Status: suite.StatusPassed})
		}
		rows = append(rows, failing)
		run := Run{Status: runSucceeded}
		scoreRun(&run, rows)
		if run.PassRate != 99 || run.Grade != "—" || !run.Quality.APlusWithheld {
			t.Fatalf("%s should withhold A+ while retaining 99%%: %+v %+v", failing.CaseID, run, run.Quality)
		}
	}
}
