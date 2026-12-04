package glm54

import (
	"testing"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

func TestBenchmarkRateLimitIsInconclusive(t *testing.T) {
	sc := benchmarkScenario{name: "4K", tokens: 4000, concurrency: 1, samples: 1}
	o := benchmarkOutcome(sc, []suite.Evidence{{
		Label:  "流式样本 1",
		Result: suite.CallResult{HTTPStatus: 429, Raw: `{"error":{"message":"rate limit"}}`},
	}})
	if o.Status != suite.StatusSkipped {
		t.Fatalf("rate limited benchmark must be inconclusive, got %s: %s", o.Status, o.Summary)
	}
	if o.Metrics["rate_limited_samples"] != 1 {
		t.Fatalf("missing rate limit metric: %+v", o.Metrics)
	}
	if o.Metrics["assessment"] != "inconclusive" {
		t.Fatalf("missing inconclusive assessment: %+v", o.Metrics)
	}
}
