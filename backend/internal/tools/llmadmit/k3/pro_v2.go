package k3

import (
	"encoding/json"
	"fmt"
	"strings"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

const ProV2SuiteID = "k3.1-pro-v2"

func IsProSuite(id string) bool {
	return id == ProSuiteID || id == ProV2SuiteID || id == ProV21SuiteID || id == ProV22SuiteID
}

func ProV2Suite() suite.Suite {
	s := ProSuite()
	s.ID, s.Name = ProV2SuiteID, "Kimi K3.1 Pro 准入标准 v2"
	for i := range s.Cases {
		c := &s.Cases[i]
		switch c.ID {
		case "F-08":
			c.Name = "固定采样参数与偏离观察"
			proReplace(c, proSamplingV2, "记录显式固定值及非固定值的接受或拒绝；官方建议省略采样字段")
		case "M-12":
			proReplace(c, proEffortV2, "low/high/max 逐档使用相同输入和 1024 输出预算；须有可观测推理，不按固定倍率比较")
		case "M-15":
			proReplace(c, proEffortInvalidV2, "reasoning_effort=medium 不在文档支持的枚举中；记录响应，不要求固定拒绝码")
		case "M-18":
			c.Level = suite.LevelRequired
			proReplace(c, proPlainText, "显式 response_format=text 返回有效 Chat 和非空正文")
		case "M-30":
			c.Level = suite.LevelRequired
			proReplace(c, proInlineVideoV2, "已声明支持视频且选中本用例时，用内联 MP4 做红蓝双对照；公网 URL 由其他用例观察")
		case "M-38":
			c.Level = suite.LevelRequired
			proReplace(c, proEOSV2, "有效 stop 响应须有正文；429、5xx、超时和输出撞顶单列，仅在有可判样本时给结论")
		case "M-39":
			c.Level = suite.LevelRequired
			proReplace(c, proCacheV2, "两次同前缀请求验证 Chat 用量及缓存计量格式；命中或写入数值为零时不判缓存故障")
		}
		switch c.ID {
		case "F-08", "M-12", "M-15", "M-18", "M-30", "M-38", "M-39":
			c.Doc.Ref = "K3.1 Pro v2 · 官方协议与项目验收"
		}
	}
	return s
}

func proSamplingV2(c *suite.CaseCtx) suite.Outcome {
	valid := proText("请回复 OK", 512)
	valid["temperature"], valid["top_p"], valid["n"] = 1.0, 0.95, 1
	valid["presence_penalty"], valid["frequency_penalty"] = 0, 0
	good, retries := chat(c, valid)
	evidence := []suite.Evidence{ev("合法固定采样参数", valid, good, retries)}
	invalid := proText("请回复 OK", 512)
	invalid["temperature"] = 0.6
	rejection, count := chat(c, invalid)
	evidence = append(evidence, ev("偏离固定温度，观察", invalid, rejection, count))
	for _, sample := range []struct {
		param string
		value any
	}{{"top_p", 0.8}, {"n", 2}} {
		req := proText("请回复 OK", 512)
		req[sample.param] = sample.value
		result, retries := chat(c, req)
		evidence = append(evidence, ev(fmt.Sprintf("偏离 %s=%v，观察", sample.param, sample.value), req, result, retries))
	}
	return suite.Outcome{Status: suite.StatusSkipped, Summary: fmt.Sprintf("显式固定值 HTTP %d；偏离温度 HTTP %d", good.HTTPStatus, rejection.HTTPStatus), Evidence: evidence}
}

func proEffortV2(c *suite.CaseCtx) suite.Outcome {
	var evidence []suite.Evidence
	var defects []suite.Defect
	for _, effort := range []string{"low", "high", "max"} {
		req := proText("请推理：9.11 和 9.9 哪个大？", 1024)
		req["reasoning_effort"] = effort
		r, retries := chat(c, req)
		evidence = append(evidence, ev(effort, req, r, retries))
		if r.HTTPStatus != 200 || r.ErrKind != "" || !proReasoningObserved(r) {
			defects = append(defects, suite.Defect{Level: "P1", Expect: effort + " 有可观测推理", Actual: fmt.Sprintf("HTTP %d / %s", r.HTTPStatus, r.FinishReason), Attribution: "待核对"})
		}
	}
	if len(defects) > 0 {
		return fail("至少一档推理不可观测", defects, evidence...)
	}
	return pass("三档推理均可观测", nil, evidence...)
}

func proReasoningObserved(r suite.CallResult) bool {
	return strings.TrimSpace(r.Reasoning) != "" || (r.Usage != nil && r.Usage.ReasoningTokens > 0)
}

func proEffortInvalidV2(c *suite.CaseCtx) suite.Outcome {
	req := proText("请回复 OK", 32)
	req["reasoning_effort"] = "medium"
	result, retries := chat(c, req)
	return suite.Outcome{Status: suite.StatusSkipped, Summary: "记录 medium 的接受或拒绝及 HTTP 状态", Evidence: []suite.Evidence{ev("未定义档位", req, result, retries)}}
}

func proPlainText(c *suite.CaseCtx) suite.Outcome {
	req := proText("请给出一句问候语。", 512)
	req["response_format"] = map[string]any{"type": "text"}
	r, retries := chat(c, req)
	_, ok := proEnvelope(r)
	return proOutcome(ok && strings.TrimSpace(r.Content) != "", "text 返回有效 Chat 和正文", r, ev("纯文本", req, r, retries))
}

func proInlineVideoV2(c *suite.CaseCtx) suite.Outcome {
	var evidence []suite.Evidence
	var defects []suite.Defect
	var warnings []suite.Defect
	var uncertain []string
	for _, probe := range []struct{ color, url string }{{"红", videoDataURI(redMP4)}, {"蓝", videoDataURI(blueMP4)}} {
		body := proText("", 4096)
		body["messages"] = videoMsg("这段视频主体是红色还是蓝色？只回答一种颜色。", probe.url)
		r, retries := chat(c, body)
		evidence = append(evidence, ev(probe.color+"色视频", body, r, retries))
		if unavailableResponse(r) || r.FinishReason == "length" {
			uncertain = append(uncertain, probe.color+"色视频未取得完整响应")
			continue
		}
		if _, ok := proEnvelope(r); !ok || r.FinishReason != "stop" {
			defects = append(defects, suite.Defect{Level: "P1", Expect: "内联 MP4 返回有效 Chat 正文并正常结束", Actual: videoResultText(r, probe.color), Attribution: "待核对"})
			continue
		}
		switch assessVideoColor(r.Content, probe.color) {
		case videoColorWrong:
			defects = append(defects, suite.Defect{Level: "P1", Expect: "内联 MP4 识别为" + probe.color + "色", Actual: videoResultText(r, probe.color), Attribution: "待核对"})
		case videoColorUnclear:
			uncertain = append(uncertain, probe.color+"色视频缺少一致、明确的颜色结论")
		case videoColorVerbose:
			warnings = append(warnings, suite.Defect{Level: "P2", Expect: "只回答一种颜色", Actual: probe.color + "色视频颜色识别正确，正文包含额外说明", Attribution: "格式"})
		}
	}
	if len(defects) > 0 {
		return fail("视频双对照存在颜色识别或响应协议失败", defects, evidence...)
	}
	if len(uncertain) > 0 {
		return pendingAudit("视频双对照："+strings.Join(uncertain, "；"), evidence...)
	}
	if len(warnings) > 0 {
		return passWithWarnings("红蓝两个内联 MP4 均识别正确，部分回答未遵循单色格式", nil, warnings, evidence...)
	}
	return pass("红蓝两个内联 MP4 均答对", nil, evidence...)
}

func proEOSV2(c *suite.CaseCtx) suite.Outcome {
	req := proText("请只回答 OK。", 512)
	var evidence []suite.Evidence
	valid := 0
	for i := 1; i <= 20; i++ {
		if c.Err() != nil {
			break
		}
		if c.Progress != nil {
			c.Progress(i-1, 20, "EOS 正常终止")
		}
		r, retries := chat(c, req)
		evidence = append(evidence, ev(fmt.Sprintf("EOS 样本 %d", i), req, r, retries))
		if r.HTTPStatus != 200 || r.ErrKind != "" || r.FinishReason != "stop" {
			continue
		}
		valid++
		if strings.TrimSpace(r.Content) == "" {
			return proOutcome(false, "stop 必须有正文", r, evidence...)
		}
	}
	if valid == 0 {
		return suite.Outcome{Status: suite.StatusSkipped, Summary: "没有可判断的 stop 样本，需复核网络、限流或输出预算", Evidence: evidence}
	}
	return pass(fmt.Sprintf("%d 个有效 stop 样本均有正文，其余请求见证据", valid), map[string]any{"valid_stop_samples": valid}, evidence...)
}

func proCacheV2(c *suite.CaseCtx) suite.Outcome {
	prefix, err := cachedPrefix(c, 2048)
	if err != nil {
		return suite.Outcome{Status: suite.StatusSkipped, Summary: "无法校准缓存样本，需复核"}
	}
	body := proText(prefix+"\n请回答 OK", 512)
	body["prompt_cache_options"] = map[string]any{"mode": "implicit", "ttl": "5m"}
	var evidence []suite.Evidence
	valid, canonical := 0, 0
	for i := 1; i <= 2; i++ {
		r, retries := chat(c, body)
		evidence = append(evidence, ev(fmt.Sprintf("同前缀 %d", i), body, r, retries))
		if r.HTTPStatus == 429 || r.HTTPStatus >= 500 || r.ErrKind == "transport" {
			continue
		}
		parsed, ok := proEnvelope(r)
		if !ok || !parsed.Usage.complete() {
			return proOutcome(false, "Chat 响应与总用量字段完整", r, evidence...)
		}
		valid++
		var raw struct {
			Usage struct {
				PromptDetails struct {
					Read  *int `json:"cached_tokens"`
					Write *int `json:"cache_write_tokens"`
				} `json:"prompt_tokens_details"`
			} `json:"usage"`
		}
		if json.Unmarshal([]byte(r.Raw), &raw) != nil {
			return proOutcome(false, "缓存响应为合法 JSON", r, evidence...)
		}
		d := raw.Usage.PromptDetails
		read, write := 0, 0
		if d.Read != nil {
			read = *d.Read
		}
		if d.Write != nil {
			write = *d.Write
		}
		if read < 0 || write < 0 || read > *parsed.Usage.Input || write > *parsed.Usage.Input-read {
			return proOutcome(false, "缓存读写均非负且总和不超过输入", r, evidence...)
		}
		if r.Usage != nil && ((r.Usage.CachedTokens > 0 && (d.Read == nil || read != r.Usage.CachedTokens)) ||
			((r.Usage.CacheWriteTokens > 0 || r.CacheWrite5m > 0) && (d.Write == nil || write <= 0))) {
			return proOutcome(false, "实际缓存用量通过标准字段报告", r, evidence...)
		}
		if d.Read != nil || d.Write != nil {
			canonical++
		}
	}
	if valid == 0 || canonical == 0 {
		return suite.Outcome{Status: suite.StatusSkipped, Summary: "本轮没有可核对的标准缓存字段，不据此判定不支持缓存", Evidence: evidence}
	}
	return pass("缓存计量格式有效，读写数值见证据", map[string]any{"valid_samples": valid, "cache_field_samples": canonical}, evidence...)
}
