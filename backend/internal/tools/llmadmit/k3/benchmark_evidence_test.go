package k3

import (
	"context"
	"strings"
	"testing"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

func TestBenchmarkUsesOnlyValidStreamAndUsageSamples(t *testing.T) {
	valid := suite.CallResult{HTTPStatus: 200, Content: "测试", Chunks: 3, TTFTMs: 24, E2EMs: 54,
		Usage: &suite.Usage{CompletionTokens: 4}, StreamAudit: &suite.StreamAudit{Finished: true, Done: true}}
	missingUsage := valid
	missingUsage.Usage = nil
	noContent := valid
	noContent.Content = ""
	incomplete := valid
	incomplete.StreamAudit = &suite.StreamAudit{Finished: true}
	badFrame := valid
	badFrame.StreamAudit = &suite.StreamAudit{Finished: true, Done: true, Issues: []string{"invalid"}}
	m, _, success, _, _ := sLoadMetrics([]sSample{{result: valid}, {result: missingUsage}, {result: noContent}, {result: incomplete}, {result: badFrame}})
	if m["ttft_samples"] != 2 || m["e2e_samples"] != 2 || m["tpot_samples"] != 1 ||
		m["tpot_p95_ms"] != 10.0 || success != 40 {
		t.Fatalf("unexpected metrics: %+v", m)
	}
	m, _, success, _, _ = sLoadMetrics([]sSample{{result: noContent}, {result: incomplete}})
	if m["ttft_p95_ms"] != nil || m["tpot_p95_ms"] != nil || m["e2e_p90_ms"] != nil || success != 0 {
		t.Fatalf("unexpected empty metrics: %+v", m)
	}
	if p95 := suite.Percentile([]float64{1, 2, 3, 4, 5, 99}, 95); p95 != 99 {
		t.Fatalf("small sample P95 = %v", p95)
	}
}

func TestObservedBenchmarkPreservesMeasuredOutcome(t *testing.T) {
	for _, status := range []string{suite.StatusPassed, suite.StatusFailed, suite.StatusSkipped} {
		c := suite.Case{ID: "B-4K", Group: suite.GroupLatency, Run: func(*suite.CaseCtx) suite.Outcome {
			return suite.Outcome{Status: status}
		}}
		proObserve(&c)
		got := c.Run(nil)
		if got.Status != status || got.Metrics["admission_observation"] != true || c.Level != suite.LevelRecord {
			t.Errorf("%s lost observed outcome: %+v", status, got)
		}
	}
}

func TestBenchmarkCalibrationKeepsRequestFailure(t *testing.T) {
	for _, tc := range []struct {
		name, status, note string
		response           suite.CallResult
	}{
		{"403", suite.StatusFailed, "HTTP 403", suite.CallResult{HTTPStatus: 403, Raw: "forbidden"}},
		{"timeout", suite.StatusFailed, "请求超时", suite.CallResult{ErrKind: "transport", ErrMsg: "context deadline exceeded"}},
		{"missing usage", suite.StatusSkipped, "证据不足", suite.CallResult{HTTPStatus: 200, Raw: "{}"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			out := bRunScenario(&suite.CaseCtx{Context: context.Background(), CompareChat: func(map[string]any) suite.CallResult { return tc.response }}, bScenarios()[0])
			if out.Status != tc.status || !strings.Contains(out.Summary, tc.note) || len(out.Evidence) != 1 ||
				out.Evidence[0].Result.Raw != tc.response.Raw || out.Metrics["target_ttft_p95_ms"] != 4000.0 ||
				out.Metrics["success_rate_percent"] != nil {
				t.Fatalf("incorrect calibration outcome: %+v", out)
			}
		})
	}
}
