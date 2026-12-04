package glm54

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"strings"
	"sync"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

type benchmarkScenario struct {
	name                         string
	tokens, concurrency, samples int
}

func benchmarkCases() []suite.Case {
	scenarios := []benchmarkScenario{
		{"4K", 4000, 10, 30}, {"12K", 12000, 8, 24}, {"16K", 16000, 6, 18}, {"32K", 32000, 6, 12},
		{"64K", 64000, 4, 8}, {"128K", 128000, 2, 6}, {"256K", 256000, 1, 6}, {"512K", 512000, 1, 6},
	}
	cases := make([]suite.Case, 0, len(scenarios))
	for _, sc := range scenarios {
		cases = append(cases, probe("GLM-B-"+sc.name, "性能基准 "+sc.name, suite.GroupLatency,
			"按输入长度测量完整流式请求", fmt.Sprintf("%d 并发，%d 个样本；以服务端 usage 验证输入规模", sc.concurrency, sc.samples),
			"任一样本失败则失败；样本不足、输入规模不符或无有效 TPOT 为证据不足；其余通过。时延及吞吐无硬门槛",
			modelDoc, true, func(c *suite.CaseCtx) suite.Outcome { return benchmark(c, sc) }))
	}
	return cases
}

func benchmark(c *suite.CaseCtx, sc benchmarkScenario) suite.Outcome {
	// Size the repeated corpus with a measured usage sample before fan-out.
	repeats := sc.tokens / 8
	wire := benchmarkRequest(c.Target.Model, repeats)
	first := benchmarkCall(c, wire, "输入校准")
	if err := exact(first, "GLM54_OK"); err != nil {
		o := fail("输入校准请求失败："+err.Error(), first)
		o.Metrics = map[string]any{"nominal_input_tokens": sc.tokens, "samples": 0}
		return o
	}
	calibrated := first.Result.Usage.PromptTokens
	var calibration []suite.Evidence
	evidence := make([]suite.Evidence, sc.samples)
	start := 0
	if benchmarkInputMatches(sc, calibrated) {
		first.Label = "流式样本 1（同时校准）"
		evidence[0] = first
		start = 1
	} else {
		calibration = append(calibration, first)
		repeats = min(2*repeats, max(1, repeats*sc.tokens/calibrated))
		wire = benchmarkRequest(c.Target.Model, repeats)
		first = benchmarkCall(c, wire, "流式样本 1（校准后）")
		evidence[0] = first
		start = 1
		if exact(first, "GLM54_OK") != nil || !benchmarkInputMatches(sc, first.Result.Usage.PromptTokens) {
			o := benchmarkOutcome(sc, evidence)
			o.Evidence = append(calibration, o.Evidence...)
			return o
		}
	}
	for start < sc.samples && c.Err() == nil && (c.CheckControl == nil || c.CheckControl() == nil) {
		end := min(start+sc.concurrency, sc.samples)
		var wg sync.WaitGroup
		for i := start; i < end; i++ {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				evidence[i] = benchmarkCall(c, wire, fmt.Sprintf("流式样本 %d", i+1))
			}(i)
		}
		wg.Wait()
		start = end
		if c.Progress != nil {
			c.Progress(start, sc.samples, "性能采样")
		}
	}
	o := benchmarkOutcome(sc, evidence)
	o.Evidence = append(calibration, o.Evidence...)
	return o
}

func benchmarkRequest(model string, repeats int) []byte {
	prompt := strings.Repeat(" 山 海 云 石 江 林 风 月", repeats) + "\n仅回答 GLM54_OK，不要其它字符。"
	body := request(prompt)
	body["model"] = model
	body["max_tokens"] = 4096
	body["stream"] = true
	body["stream_options"] = map[string]any{"include_usage": true}
	wire, _ := json.Marshal(body)
	return wire
}

func benchmarkCall(c *suite.CaseCtx, wire []byte, name string) suite.Evidence {
	var r suite.CallResult
	if c.CompareChat != nil {
		var body map[string]any
		_ = json.Unmarshal(wire, &body)
		r = c.CompareChat(body)
	} else {
		r = c.Client.ReplayChat(c, c.Target, wire, true, suite.TimeoutLarge)
	}
	request := string(wire)
	if len(wire) > 2048 {
		request = strings.ToValidUTF8(string(wire[:2048]), "") + fmt.Sprintf(" [截断，原始 %d 字节，SHA256=%x]", len(wire), sha256.Sum256(wire))
	}
	return suite.Evidence{Label: name, Request: request, Result: r}
}

func benchmarkInputMatches(sc benchmarkScenario, n int) bool {
	return n >= sc.tokens*8/10 && n <= sc.tokens*12/10
}

func benchmarkOutcome(sc benchmarkScenario, evidence []suite.Evidence) suite.Outcome {
	attempted, successful, sized := 0, 0, 0
	samples := map[string][]float64{}
	failures := map[int]int{}
	kept := make([]suite.Evidence, 0, len(evidence))
	for _, e := range evidence {
		if e.Label == "" {
			continue
		}
		kept = append(kept, e)
		attempted++
		r := e.Result
		if err := exact(e, "GLM54_OK"); err != nil {
			failures[r.HTTPStatus]++
			continue
		}
		if _, err := audit(r); err != nil {
			failures[r.HTTPStatus]++
			continue
		}
		successful++
		if !benchmarkInputMatches(sc, r.Usage.PromptTokens) {
			continue
		}
		sized++
		samples["input_tokens"] = append(samples["input_tokens"], float64(r.Usage.PromptTokens))
		if r.TTFTContentMs > 0 {
			samples["ttft_content"] = append(samples["ttft_content"], float64(r.TTFTContentMs))
		}
		if r.E2EMs > 0 {
			samples["e2e"] = append(samples["e2e"], float64(r.E2EMs))
		}
		if r.TTFTMs > 0 {
			samples["ttft"] = append(samples["ttft"], float64(r.TTFTMs))
			if elapsed := r.E2EMs - r.TTFTMs; elapsed > 0 && r.Usage.CompletionTokens > 1 {
				tpot := float64(elapsed) / float64(r.Usage.CompletionTokens-1)
				samples["tpot"] = append(samples["tpot"], tpot)
				samples["otps"] = append(samples["otps"], 1000/tpot)
			}
		}
	}
	metrics := map[string]any{"samples": attempted, "planned_samples": sc.samples, "concurrency": sc.concurrency,
		"nominal_input_tokens": sc.tokens, "valid_input_samples": sized, "successful_samples": successful, "failed_http_counts": failures,
		"benchmark_evidence_version": 1}
	if limited := failures[429]; limited > 0 {
		metrics["rate_limited_samples"] = limited
	}
	if attempted > 0 {
		metrics["success_rate_percent"] = 100 * float64(successful) / float64(attempted)
	}
	if sized > 0 {
		metrics["calibrated_input_tokens"] = suite.Percentile(samples["input_tokens"], 50)
	}
	for _, name := range []string{"ttft", "ttft_content", "e2e", "tpot", "otps"} {
		values := samples[name]
		metrics[name+"_samples"] = len(values)
		for _, percentile := range []int{50, 95, 99} {
			if len(values) > 0 {
				key := fmt.Sprintf("%s_p%d", name, percentile)
				if name != "otps" {
					key += "_ms"
				}
				metrics[key] = suite.Percentile(values, float64(percentile))
			}
		}
	}
	summary := fmt.Sprintf("成功 %d/%d，输入规模符合 %d/%d；TPOT/TPS 按服务端输出 Token（可能含推理）计算", successful, attempted, sized, successful)
	var o suite.Outcome
	switch {
	case failures[429] > 0:
		o = insufficient(fmt.Sprintf("渠道限流 %d 次，无法取得完整性能样本；%s", failures[429], summary), kept...)
		metrics["assessment"] = "inconclusive"
	case successful < attempted:
		o = fail(summary, kept...)
	case attempted < sc.samples || sized < successful || len(samples["tpot"]) == 0:
		o = insufficient(summary, kept...)
		metrics["assessment"] = "inconclusive"
	default:
		o = pass(summary, kept...)
	}
	o.Metrics = metrics
	return o
}
