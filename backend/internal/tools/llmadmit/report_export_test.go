package llmadmit

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"regexp"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

func TestCustomExportSelectedResults(t *testing.T) {
	runner, st := setupRunner(t)
	m := &Module{db: st.DB, runner: runner}
	run := Run{ID: "export-run", Suite: "k3.1-pro-v2.2", SuiteName: "Kimi K3.1 Pro", BaseURL: "https://example.test/v1", Status: runSucceeded, Verdict: "0 项未通过 · 1 项证据不足"}
	history := Run{ID: "history-run", Suite: "k3-v1", SuiteName: "旧标准", BaseURL: "https://example.test/v1", Status: runSucceeded, Verdict: "旧报告原裁决"}
	rows := []CaseResult{
		{RunID: run.ID, Seq: 1, CaseID: "M-03", Group: "format", Level: "P1", Status: suite.StatusPassed, Summary: "流式通过"},
		{RunID: run.ID, Seq: 2, CaseID: "M-39", Group: "cache", Level: "P1", Status: suite.StatusSkipped, Metrics: `{"assessment":"inconclusive"}`, Summary: "证据不足：缺少缓存写入"},
		{RunID: run.ID, Seq: 3, CaseID: "M-43", Group: "format", Level: "P2", Status: suite.StatusSkipped, Metrics: `{"assessment":"observation"}`, Summary: "观察：拒绝畸形请求"},
		{RunID: history.ID, Seq: 1, CaseID: "M-39", Group: "cache", Level: "required", Status: suite.StatusSkipped, Summary: "旧任务未选择"},
	}
	oldFailure := CaseAttempt{RunID: run.ID, CaseID: "M-03", AttemptNo: 1, Status: suite.StatusFailed, Summary: "历史流式失败"}
	oldCache := CaseAttempt{RunID: run.ID, CaseID: "M-39", AttemptNo: 1, Status: suite.StatusPassed, Summary: "历史缓存通过"}
	for _, v := range []any{&run, &history, &rows, &oldFailure, &oldCache} {
		if err := st.DB.Create(v).Error; err != nil {
			t.Fatal(err)
		}
	}
	routes := gin.New()
	routes.GET("/runs/:rid/export", m.export)
	routes.GET("/runs/:rid/export/custom", m.exportCustom)
	request := func(path string, q url.Values, want int) []byte {
		t.Helper()
		rec := httptest.NewRecorder()
		routes.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path+"?"+q.Encode(), nil))
		if rec.Code != want {
			t.Fatalf("status=%d want=%d: %s", rec.Code, want, rec.Body.String())
		}
		return rec.Body.Bytes()
	}
	decode := func(raw []byte) report {
		t.Helper()
		var rep report
		if err := json.Unmarshal(raw, &rep); err != nil {
			t.Fatal(err)
		}
		return rep
	}
	base := "/runs/" + run.ID + "/export"
	query := func(format string) url.Values {
		return url.Values{"format": {format}, "type": {"masked"}, "watermark": {"0"}}
	}
	ordinary := decode(request(base, query("json"), 200))
	all := decode(request(base+"/custom", query("json"), 200))
	if !reflect.DeepEqual(ordinary.Summary, all.Summary) || ordinary.Verdict != all.Verdict || all.Summary.Inconclusive != 1 || all.Summary.Observation != 1 {
		t.Fatalf("ordinary=%+v custom=%+v", ordinary.Summary, all.Summary)
	}
	for _, tc := range []struct {
		name, ids, sources                               string
		total, passed, failed, observation, inconclusive int
	}{
		{"single inconclusive", "M-39", "", 1, 0, 0, 0, 1},
		{"single pass excluding cache", "M-03", "", 1, 1, 0, 0, 0},
		{"multiple including cache", "M-03,M-39,M-43", "", 3, 1, 0, 1, 1},
		{"multiple excluding cache", "M-03,M-43", "", 2, 1, 0, 1, 0},
		{"historical cache replaces current", "M-39", fmt.Sprintf(`{"M-39":"%d"}`, oldCache.ID), 1, 1, 0, 0, 0},
		{"historical failed plus current evidence", "M-03,M-39", fmt.Sprintf(`{"M-03":"%d"}`, oldFailure.ID), 2, 0, 1, 0, 1},
		{"attempt cannot substitute another case", "M-39", fmt.Sprintf(`{"M-39":"%d"}`, oldFailure.ID), 1, 0, 0, 0, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			q := query("json")
			q.Set("case_ids", tc.ids)
			if tc.sources != "" {
				q.Set("sources", tc.sources)
			}
			rep := decode(request(base+"/custom", q, 200))
			s := rep.Summary
			if rep.Environment.PresetName != fmt.Sprintf("按细则导出（%d 项）", tc.total) {
				t.Fatal(rep.Environment.PresetName)
			}
			if tc.inconclusive > 0 && tc.failed == 0 && levelStats(rep)["P1"].label() != "待复核" {
				t.Fatal("PDF level badge must show evidence is pending")
			}
			if len(rep.Cases) != tc.total || s.Total != tc.total || s.Passed != tc.passed || s.Failed != tc.failed || s.Observation != tc.observation || s.Inconclusive != tc.inconclusive || strings.Contains(rep.Verdict, "证据不足") != (tc.inconclusive > 0) {
				t.Fatalf("summary=%+v verdict=%q cases=%d", s, rep.Verdict, len(rep.Cases))
			}
			if tc.inconclusive > 0 && !strings.Contains(rep.Verdict, fmt.Sprintf("%d 项证据不足", tc.inconclusive)) {
				t.Fatal(rep.Verdict)
			}
		})
	}
	for _, ids := range []string{"", "unknown", "M-39,unknown"} {
		q := query("json")
		q.Set("case_ids", ids)
		request(base+"/custom", q, 400)
	}
	for _, format := range []string{"md", "pdf"} {
		q := query(format)
		standard := request(base, q, 200)
		custom := request(base+"/custom", q, 200)
		if format == "pdf" {
			// Two PDF exports may be rendered in different wall-clock seconds.
			creationDate := regexp.MustCompile("/CreationDate ?[(]D:[^)]*[)]")
			standard = creationDate.ReplaceAll(standard, nil)
			custom = creationDate.ReplaceAll(custom, nil)
		}
		if !bytes.Equal(standard, custom) {
			t.Fatalf("same-scope %s exports differ", format)
		}
		q.Set("case_ids", "M-39")
		subset := request(base+"/custom", q, 200)
		if format == "pdf" && !bytes.HasPrefix(subset, []byte("%PDF-")) {
			t.Fatal("invalid PDF")
		}
		if format == "md" && !bytes.Contains(subset, []byte("观察 0 · 证据不足 1")) {
			t.Fatal("Markdown omitted diagnostics")
		}
	}
	old := decode(request("/runs/"+history.ID+"/export", query("json"), 200))
	oldCustom := decode(request("/runs/"+history.ID+"/export/custom", query("json"), 200))
	if old.Verdict != history.Verdict || old.Environment.Suite != history.Suite || oldCustom.Summary.Skipped != 1 || oldCustom.Summary.Inconclusive != 0 || oldCustom.Summary.Observation != 0 {
		t.Fatalf("history changed: %+v %+v", old, oldCustom)
	}
	saved := decode(request(base, query("json"), 200))
	if !reflect.DeepEqual(ordinary, saved) {
		t.Fatal("export modified the original report")
	}
}
