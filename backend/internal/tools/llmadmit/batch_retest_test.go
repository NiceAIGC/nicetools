package llmadmit

import (
	"reflect"
	"strings"
	"testing"
	"time"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

func TestExplicitScopeDoesNotRunUndeclaredOrDisabledCases(t *testing.T) {
	r, st := setupRunner(t)
	std := fixtureSuite()
	calls := make(chan string, 8)
	probe := func(id, group, capability string, disabled bool) suite.Case {
		return suite.Case{ID: id, Name: id, Group: group, Capability: capability, Disabled: disabled, Level: suite.LevelRecord,
			Run: func(*suite.CaseCtx) suite.Outcome {
				calls <- id
				return suite.Outcome{Status: suite.StatusPassed}
			}}
	}
	std.Cases = append(std.Cases, probe("CACHE", suite.GroupCache, "", false),
		probe("VIDEO", suite.GroupFormat, "video", false), probe("DISABLED", suite.GroupFormat, "", true))
	r.suites[std.ID] = std
	server := fakeGateway(0)
	defer server.Close()
	target := suite.Target{BaseURL: server.URL, APIKey: "sk-test", Model: "kimi-k3"}
	for _, ids := range [][]string{nil, {}, {"G1"}, {"VIDEO", "DISABLED"}} {
		if _, err := r.startWithCases("tester", std, target, suite.PresetAll, "", nil, nil, ids, "", true); err == nil {
			t.Fatalf("accepted scope without a runnable case: %v", ids)
		}
	}
	run, err := r.startWithCases("tester", std, target, suite.PresetAll, "", nil, nil,
		[]string{"CACHE", "T-02", "VIDEO", "DISABLED", "CACHE"}, "", true)
	if err != nil {
		t.Fatal(err)
	}
	waitStatus(t, r, run.ID, 5*time.Second, runSucceeded)
	close(calls)
	var invoked []string
	for id := range calls {
		invoked = append(invoked, id)
	}
	if !reflect.DeepEqual(invoked, []string{"CACHE"}) {
		t.Fatalf("unexpected calls: %v", invoked)
	}
	var rows []CaseResult
	if err := st.DB.Where("run_id = ?", run.ID).Order("seq").Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, row := range rows {
		ids = append(ids, row.CaseID)
		if row.CaseID == "VIDEO" && row.Status != suite.StatusExempt || row.CaseID == "DISABLED" && row.Status != suite.StatusSkipped {
			t.Fatalf("unexpected non-execution result: %s %s", row.CaseID, row.Status)
		}
	}
	if !reflect.DeepEqual(ids, []string{"G1", "T-02", "CACHE", "VIDEO", "DISABLED"}) {
		t.Fatalf("unexpected execution scope: %v", ids)
	}
}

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
	if report.Grade != "A+" || report.Summary.Passed != 1 || report.Quality.Scope != "单项复测" || report.SourceRunID != source.ID || !strings.Contains(renderMarkdown(report), "不代表整套准入通过") {
		t.Fatalf("unexpected report %+v", report)
	}
}
