package k3

import (
	"math"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

var benchmarkLatencyGates = []struct {
	Key, Label string
	TPOT       bool
}{
	{"ttft_p50_ms", "TTFT P50", false},
	{"ttft_p95_ms", "TTFT P95", false},
	{"tpot_p50_ms", "TPOT P50", true},
	{"tpot_p95_ms", "TPOT P95", true},
	{"e2e_p90_ms", "E2E P90", false},
}

func benchmarkNumber(v any) float64 {
	switch n := v.(type) {
	case float64:
		return n
	case int:
		return float64(n)
	default:
		return 0
	}
}

// ReviewArchivedBenchmark uses only recorded sample statistics. An original
// result is never rewritten, and missing timing evidence cannot become a pass.
func ReviewArchivedBenchmark(m map[string]any) (string, bool) {
	if benchmarkNumber(m["benchmark_evidence_version"]) > 0 || benchmarkNumber(m["minimum_samples"]) <= 0 {
		return "", false
	}
	n := benchmarkNumber(m["samples"])
	if n < benchmarkNumber(m["minimum_samples"]) {
		return suite.StatusSkipped, true
	}
	success, hasSuccess := m["success_rate_percent"].(float64)
	successThreshold, hasSuccessThreshold := m["target_success_rate_percent"].(float64)
	errorRate, hasError := m["error_rate_percent"].(float64)
	errorThreshold, hasErrorThreshold := m["target_error_rate_percent"].(float64)
	if !hasSuccess || !hasSuccessThreshold || !hasError || !hasErrorThreshold {
		return suite.StatusSkipped, true
	}
	if success < successThreshold || errorRate > errorThreshold ||
		benchmarkNumber(m["uncontrolled_requests"]) > 0 {
		return suite.StatusFailed, true
	}
	tpotComplete := success > 0 && benchmarkNumber(m["tpot_samples"]) == math.Round(n*success/100) &&
		benchmarkNumber(m["usage_missing_samples"]) == 0
	complete := tpotComplete
	ttftP95, hasTTFTP95 := ArchivedTTFTP95(m)
	for _, gate := range benchmarkLatencyGates {
		if gate.TPOT && !tpotComplete {
			continue
		}
		value, ok := m[gate.Key].(float64)
		target, hasTarget := m["target_"+gate.Key].(float64)
		if !ok || !hasTarget || value <= 0 {
			complete = false
			continue
		}
		if hasTTFTP95 && gate.Key == "ttft_p95_ms" {
			value = ttftP95
		}
		if value > target {
			return suite.StatusFailed, true
		}
	}
	if !complete {
		return suite.StatusSkipped, true
	}
	return suite.StatusPassed, true
}

func ArchivedTTFTP95(m map[string]any) (float64, bool) {
	if benchmarkNumber(m["benchmark_evidence_version"]) > 0 {
		return 0, false
	}
	values, ok := m["sample_ttft_ms"].([]any)
	if !ok || len(values) == 0 || float64(len(values)) != benchmarkNumber(m["samples"]) {
		return 0, false
	}
	ttft := make([]float64, 0, len(values))
	for _, item := range values {
		if value := benchmarkNumber(item); value > 0 {
			ttft = append(ttft, value)
		}
	}
	if len(ttft) != len(values) {
		return 0, false
	}
	return suite.Percentile(ttft, 95), true
}
