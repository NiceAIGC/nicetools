package llmadmit

import (
	"strings"
	"testing"
	"time"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

func TestBatchRetestUsesNewRunAndPreservesSource(t *testing.T) {
	server := fakeGateway(0)
	defer server.Close()
	r, st := setupRunner(t)
	std := fixtureSuite()
	source := Run{ID: "source-run", Suite: std.ID, SuiteName: std.Name, Status: runFailed, Verdict: "旧报告", CreatedAt: time.Now()}
	if err := st.DB.Create(&source).Error; err != nil {
		t.Fatal(err)
	}
	row := CaseResult{RunID: source.ID, CaseID: "T-02", Level: "P1", Status: suite.StatusFailed, Summary: "原始失败"}
	if err := st.DB.Create(&row).Error; err != nil {
		t.Fatal(err)
	}
	target := suite.Target{BaseURL: server.URL, APIKey: "sk-test", Model: "kimi-k3"}
	for _, ids := range [][]string{nil, {}, {"G1"}, {"invalid"}} {
		if _, err := r.StartWithCases("tester", std, target, suite.PresetFormat, "", nil, nil, ids, source.ID); err == nil {
			t.Fatalf("accepted invalid scope %v", ids)
		}
	}
	run, err := r.StartWithCases("tester", std, target, suite.PresetFormat, "", nil, nil, []string{"T-02"}, source.ID)
	if err != nil {
		t.Fatal(err)
	}
	final := waitStatus(t, r, run.ID, 5*time.Second, runSucceeded)
	if final.ID == source.ID || final.SourceRunID != source.ID || final.TotalCases != 2 || !strings.Contains(final.Verdict, "本次复测范围") {
		t.Fatalf("unexpected %+v", final)
	}
	var actual []CaseResult
	if err := st.DB.Where("run_id = ?", run.ID).Order("seq").Find(&actual).Error; err != nil {
		t.Fatal(err)
	}
	if len(actual) != 2 || actual[0].CaseID != "G1" || actual[1].CaseID != "T-02" {
		t.Fatalf("scope %+v", actual)
	}
	var old CaseResult
	if err := st.DB.First(&old, row.ID).Error; err != nil || old.Status != suite.StatusFailed || old.Summary != row.Summary {
		t.Fatalf("source changed: %+v %v", old, err)
	}
	m := &Module{runner: r}
	report := m.buildReport(final, actual, true, "", true)
	if report.Grade != "—" || report.SourceRunID != source.ID || !strings.Contains(renderMarkdown(report), "不代表整套准入通过") {
		t.Fatalf("unexpected report %+v", report)
	}
}
