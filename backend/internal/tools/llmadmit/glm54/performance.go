package glm54

import (
	"encoding/json"
	"fmt"
	"strings"
	"sync"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

func cache(c *suite.CaseCtx) suite.Outcome {
	prefix := strings.Repeat("Shared reference: deterministic cache admission fixture with no private data.\n", 512)
	b := request(prefix + "\nIgnore the reference text; only answer GLM54_OK.")
	es := []suite.Evidence{}
	for i := 0; i < 2; i++ {
		e := invoke(c, b, suite.TimeoutNormal)
		e.Label = fmt.Sprintf("相同前缀请求 %d", i+1)
		es = append(es, e)
		if err := exact(e, "GLM54_OK"); err != nil {
			return fail(err.Error(), es...)
		}
	}
	var wire struct {
		Usage struct {
			PromptDetails struct {
				Cached *int `json:"cached_tokens"`
			} `json:"prompt_tokens_details"`
		} `json:"usage"`
	}
	_ = json.Unmarshal([]byte(es[1].Result.Raw), &wire)
	if wire.Usage.PromptDetails.Cached == nil || *wire.Usage.PromptDetails.Cached == 0 {
		return insufficient("重复请求未观察到正缓存命中；无官方最小前缀/TTL保证，不宣称缓存不支持", es...)
	}
	if *wire.Usage.PromptDetails.Cached < 0 || *wire.Usage.PromptDetails.Cached > es[1].Result.Usage.PromptTokens {
		return fail("官方cached_tokens字段越界", es...)
	}
	o := pass("真实重复前缀观察到有效缓存命中", es...)
	o.Metrics = map[string]any{"first_cached_tokens": es[0].Result.Usage.CachedTokens, "second_cached_tokens": es[1].Result.Usage.CachedTokens}
	return o
}
func stability(c *suite.CaseCtx, n int, concurrent bool) suite.Outcome {
	es := make([]suite.Evidence, n)
	run := func(i int) {
		b := request("仅回答 GLM54_OK，不要其它字符。")
		b["stream"] = true
		b["stream_options"] = map[string]any{"include_usage": true}
		es[i] = invoke(c, b, suite.TimeoutNormal)
		es[i].Label = fmt.Sprintf("样本 %d", i+1)
	}
	if concurrent {
		var wg sync.WaitGroup
		for i := 0; i < n; i++ {
			wg.Add(1)
			go func(i int) { defer wg.Done(); run(i) }(i)
		}
		wg.Wait()
	} else {
		for i := 0; i < n; i++ {
			run(i)
		}
	}
	return stabilityOutcome(es)
}

func stabilityOutcome(es []suite.Evidence) suite.Outcome {
	n, success := len(es), 0
	durations := []float64{}
	ttft := []float64{}
	contentTTFT := []float64{}
	tpot := []float64{}
	httpFailures := map[int]int{}
	for _, e := range es {
		_, auditErr := audit(e.Result)
		if exact(e, "GLM54_OK") != nil || auditErr != nil {
			if e.Result.HTTPStatus != 200 {
				httpFailures[e.Result.HTTPStatus]++
			}
			continue
		}
		success++
		r := e.Result
		if r.TTFTContentMs > 0 {
			contentTTFT = append(contentTTFT, float64(r.TTFTContentMs))
		}
		if r.E2EMs > 0 {
			durations = append(durations, float64(r.E2EMs))
		}
		if r.TTFTMs > 0 {
			ttft = append(ttft, float64(r.TTFTMs))
			if r.E2EMs > r.TTFTMs && r.Usage.CompletionTokens > 1 {
				tpot = append(tpot, float64(r.E2EMs-r.TTFTMs)/float64(r.Usage.CompletionTokens-1))
			}
		}
	}
	status := suite.StatusPassed
	if success != n {
		status = suite.StatusFailed
	}
	o := outcome(status, fmt.Sprintf("%d/%d次有效成功；延迟仅实测观察，无官方SLA阈值", success, n), es...)
	if count := httpFailures[429]; count > 0 {
		o.Summary += fmt.Sprintf("；%d 次 HTTP 429，当前线路的限额或服务负载可能影响结果", count)
	}
	o.Metrics = map[string]any{"samples": n, "successes": success, "success_rate": float64(success) / float64(n),
		"sample_caveat": "小样本分布，仅统计完整成功请求的有效延迟；TPOT 使用服务端输出用量（可能包含推理）", "admission_observation": true}
	if len(httpFailures) > 0 {
		o.Metrics["failed_http_counts"] = httpFailures
	}
	for name, samples := range map[string][]float64{"ttft": ttft, "ttft_content": contentTTFT, "tpot": tpot, "e2e": durations} {
		o.Metrics[name+"_samples"] = len(samples)
		if len(samples) > 0 {
			o.Metrics[name+"_p50_ms"] = suite.Percentile(samples, 50)
			o.Metrics[name+"_p95_ms"] = suite.Percentile(samples, 95)
		}
	}
	return o
}
// invokeLarge uses a header timeout long enough for 1M-input/128K-output probes.
// Transport failure is evidence-insufficient, not proof that the model rejected
// the request.
func invokeLarge(c *suite.CaseCtx, b map[string]any) (suite.Evidence, bool) {
	local := *c
	local.Client = suite.NewClientWithHeaderTimeout(suite.TimeoutOutput)
	local.Client.OnRequest = c.OnRequest
	e := invoke(&local, b, suite.TimeoutOutput)
	if e.Result.HTTPStatus == 0 || e.Result.ErrKind != "" {
		return e, false
	}
	return e, true
}
func longContext(c *suite.CaseCtx) suite.Outcome {
	// Character count is not advertised as token count. The observed usage calibrates the probe.
	half := strings.Repeat("天", 475000)
	b := request("首部标记：GLM54_BEGIN_A7\n" + half + "\n中部标记：GLM54_MIDDLE_B8\n" + half + "\n尾部标记：GLM54_END_C9\n仅原样输出首中尾三个标记，用逗号分隔，不要空格。")
	e, ok := invokeLarge(c, b)
	if !ok {
		return insufficient("长上下文请求传输失败或超时，未取得可判定响应", e)
	}
	if err := exact(e, "GLM54_BEGIN_A7,GLM54_MIDDLE_B8,GLM54_END_C9"); err != nil {
		return fail(err.Error(), e)
	}
	tokens := e.Result.Usage.PromptTokens
	if tokens < 900000 {
		return insufficient(fmt.Sprintf("实际输入%d tokens，尚未到达900K–1M容量校准区间", tokens), e)
	}
	if tokens > 1000000 {
		return fail(fmt.Sprintf("实际输入%d tokens超出本探测1M口径", tokens), e)
	}
	o := pass("接近1M上下文的真实计量及三位置回收通过；不是精确边界证明", e)
	o.Metrics = map[string]any{"prompt_tokens": tokens}
	return o
}
func longOutput(c *suite.CaseCtx) suite.Outcome {
	b := request("只输出JSON对象，唯一键items，其值是从0到9999的全部整数数组，不要省略，不要Markdown。")
	b["max_tokens"] = 131072
	b["response_format"] = map[string]any{"type": "json_object"}
	e, ok := invokeLarge(c, b)
	if !ok {
		return insufficient("长输出请求传输失败或超时，未取得可判定响应", e)
	}
	if err := valid(e.Result, "stop"); err != nil {
		return fail(err.Error(), e)
	}
	var got map[string]json.RawMessage
	var items []int
	if json.Unmarshal([]byte(e.Result.Content), &got) != nil || len(got) != 1 || json.Unmarshal(got["items"], &items) != nil || len(items) != 10000 {
		return fail("长输出JSON不完整或数量错误", e)
	}
	for i, v := range items {
		if i != v {
			return fail(fmt.Sprintf("items[%d]=%d", i, v), e)
		}
	}
	o := pass("10000项完整且按序；128K为请求预算，不冒充实际生成128K", e)
	o.Metrics = map[string]any{"completion_tokens": e.Result.Usage.CompletionTokens, "requested_max_tokens": 131072}
	return o
}
