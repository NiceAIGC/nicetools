package k3

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

type cacheAudit struct {
	Read      *int     `json:"read,omitempty"`
	Write     *int     `json:"write,omitempty"`
	Write5m   *int     `json:"write_5m,omitempty"`
	Write1h   *int     `json:"write_1h,omitempty"`
	Conflicts []string `json:"conflicts,omitempty"`
}

func inspectCache(r suite.CallResult, caseID string) cacheAudit {
	var a cacheAudit
	var root map[string]json.RawMessage
	var usage map[string]json.RawMessage
	_ = json.Unmarshal([]byte(r.Raw), &root)
	_ = json.Unmarshal(root["usage"], &usage)
	child := func(obj map[string]json.RawMessage, key string) map[string]json.RawMessage {
		var fields map[string]json.RawMessage
		_ = json.Unmarshal(obj[key], &fields)
		return fields
	}
	count := func(dst **int, raw json.RawMessage, label string) {
		if len(raw) == 0 {
			return
		}
		var n *int
		if json.Unmarshal(raw, &n) != nil || n == nil || *n < 0 {
			a.Conflicts = append(a.Conflicts, label+" 必须为非负整数")
			return
		}
		if *dst != nil && **dst != *n {
			a.Conflicts = append(a.Conflicts, label+" 同口径数值不一致")
			return
		}
		*dst = n
	}
	header := func(dst **int, key string) {
		for name, value := range r.ResponseHeaders {
			if !strings.EqualFold(name, key) {
				continue
			}
			n, err := strconv.Atoi(strings.TrimSpace(value))
			if err != nil || n < 0 {
				a.Conflicts = append(a.Conflicts, key+" 必须为非负整数")
				continue
			}
			count(dst, []byte(strconv.Itoa(n)), key)
		}
	}
	if caseID == "M-57" {
		count(&a.Read, usage["cache_read_input_tokens"], "cache_read_input_tokens")
		count(&a.Write, usage["cache_creation_input_tokens"], "cache_creation_input_tokens")
		creation := child(usage, "cache_creation")
		count(&a.Write5m, creation["ephemeral_5m_input_tokens"], "Messages 5m 写入")
		count(&a.Write1h, creation["ephemeral_1h_input_tokens"], "Messages 1h 写入")
	} else {
		inputKey := "prompt_tokens"
		if caseID == "M-56" {
			inputKey = "input_tokens"
		}
		details := child(usage, inputKey+"_details")
		for _, fields := range []map[string]json.RawMessage{details, usage} {
			count(&a.Read, fields["cached_tokens"], "cached_tokens")
			count(&a.Read, fields["cache_read_tokens"], "cache_read_tokens")
			count(&a.Write, fields["cache_write_tokens"], "cache_write_tokens")
			count(&a.Write, fields["created_cache_tokens"], "created_cache_tokens")
			ttl := child(fields, "cache_write_tokens_details")
			count(&a.Write5m, ttl["ttl_5m_tokens"], "5m 写入")
			count(&a.Write1h, ttl["ttl_1h_tokens"], "1h 写入")
		}
		count(&a.Write1h, usage["cache_write_1h_tokens"], "1h 写入")
		var input *int
		count(&input, usage[inputKey], inputKey)
		if input != nil && (number(a.Read) > *input || number(a.Write) > *input-number(a.Read)) {
			a.Conflicts = append(a.Conflicts, "缓存读写合计超过输入计数")
		}
	}
	header(&a.Write5m, "Msh-Usage-Cache-Write-Tokens-5m")
	header(&a.Write1h, "Msh-Usage-Cache-Write-Tokens-1h")
	if a.Write != nil && (number(a.Write5m) > *a.Write || number(a.Write1h) > *a.Write-number(a.Write5m)) {
		a.Conflicts = append(a.Conflicts, "TTL 分档写入超过总写入")
	}
	return a
}

func number(n *int) int {
	if n == nil {
		return 0
	}
	return *n
}

func cacheCountText(n *int) string {
	if n == nil {
		return "字段缺失"
	}
	return strconv.Itoa(*n)
}

func (a cacheAudit) summary() string {
	return fmt.Sprintf("读取 %s，写入 %s，5m 写入 %s，1h 写入 %s", cacheCountText(a.Read), cacheCountText(a.Write), cacheCountText(a.Write5m), cacheCountText(a.Write1h))
}

func auditCache(c *suite.CaseCtx, caseID string, pro bool) suite.Outcome {
	prefix, _, calibration, err := fillPromptEvidence(c, 2048)
	if err != nil {
		return pendingAudit("缓存前缀校准失败："+err.Error(), calibration...)
	}
	ttl := "1h"
	if caseID == "M-39" {
		ttl = "5m"
	}
	var evidence []suite.Evidence
	var samples []cacheAudit
	var notes []string
	var conflicts []string
	var invalidEnvelope []string
	// All three wire protocols observe a first write and immediate replay.
	// The 1h retention duration still requires a separate idle test.
	const required = 2
	for i := 0; i < required; i++ {
		if sControlled(c) || c.Err() != nil {
			break
		}
		options := map[string]any{"mode": "implicit", "ttl": ttl}
		body := map[string]any{"messages": userMsg(prefix + "\n请简短回答：你好"), "max_tokens": 32, "prompt_cache_options": options}
		var r suite.CallResult
		switch caseID {
		case "M-56":
			body = map[string]any{"input": prefix + "\n请简短回答：你好", "max_output_tokens": 16, "prompt_cache_options": options}
			r = c.Client.Responses(c, c.Target, body, suite.TimeoutNormal)
		case "M-57":
			delete(body, "prompt_cache_options")
			body["cache_control"] = map[string]any{"type": "ephemeral", "ttl": ttl}
			r = c.Client.Messages(c, c.Target, body, suite.TimeoutNormal)
		default:
			if pro {
				body = proText(prefix+"\n请简短回答：你好", 512)
				body["prompt_cache_options"] = options
			}
			r = c.Client.Chat(c, c.Target, body, suite.TimeoutNormal)
		}
		label := fmt.Sprintf("缓存样本 %d", i+1)
		evidence = append(evidence, ev(label, body, r, 0))
		if unavailableResponse(r) || r.HTTPStatus != 200 {
			notes = append(notes, label+" "+negativeObservation(r))
			continue
		}
		if caseID == "M-39" && pro {
			parsed, ok := proEnvelope(r)
			if !ok || !parsed.Usage.complete() {
				invalidEnvelope = append(invalidEnvelope, label+" Chat 响应与总用量不完整")
			}
		}
		a := inspectCache(r, caseID)
		if r.ErrKind != "" && len(a.Conflicts) == 0 {
			notes = append(notes, label+" HTTP 200 但响应无法解析")
			continue
		}
		samples = append(samples, a)
		notes = append(notes, label+" "+a.summary())
		conflicts = append(conflicts, a.Conflicts...)
	}
	details := strings.Join(notes, "；")
	finish := func(out suite.Outcome) suite.Outcome {
		if out.Metrics == nil {
			out.Metrics = map[string]any{}
		}
		out.Metrics["cache_samples"] = samples
		return out
	}
	if len(invalidEnvelope) > 0 {
		return finish(protocolFailure(strings.Join(invalidEnvelope, "；")+"；"+details, evidence...))
	}
	if len(conflicts) > 0 {
		finding := "计数或响应冲突：" + strings.Join(conflicts, "；") + "；" + details
		if caseID == "M-39" {
			return finish(pendingAudit(finding, evidence...))
		}
		return finish(suite.Outcome{Status: suite.StatusSkipped, Summary: "观察：" + finding, Metrics: map[string]any{"assessment": "observation"}, Evidence: evidence})
	}
	if len(samples) != required {
		return finish(pendingAudit("缺少可比的缓存响应；"+details, evidence...))
	}
	if caseID == "M-39" {
		warm, replay := samples[0], samples[1]
		wrote := number(warm.Write) > 0 || number(warm.Write5m) > 0
		if wrote && replay.Read != nil && *replay.Read == 0 {
			return finish(protocolFailure("已确认首写，立即重发的缓存命中计量明确为 0；"+details, evidence...))
		}
		if !wrote {
			return finish(pendingAudit("首次请求缺少正写入证据，无法确认缓存已经建立；"+details, evidence...))
		}
		if replay.Read == nil {
			return finish(pendingAudit("已确认首写，但重发响应未返回缓存读取字段；"+details, evidence...))
		}
		return finish(pass("已观测到写入与命中；"+details, nil, evidence...))
	}
	if number(samples[0].Write1h) == 0 {
		return finish(pendingAudit("未取得正的 1h 分档写入证据；"+details, evidence...))
	}
	if number(samples[1].Read) == 0 {
		return finish(pendingAudit("已取得 1h 首写，但未取得立即重发的正命中；"+details, evidence...))
	}
	replay := samples[1]
	if number(replay.Write) > 0 || number(replay.Write5m) > 0 || number(replay.Write1h) > 0 {
		return finish(pendingAudit("立即重发已命中但同时出现新写入；"+details, evidence...))
	}
	if replay.Write == nil && (replay.Write1h == nil || replay.Write5m == nil) {
		return finish(pendingAudit("已观测到立即命中，但回包未明确记录有无新写入；"+details, evidence...))
	}
	return finish(pass("已取得 1h 首写和立即重发命中；留存时长待验证；"+details, nil, evidence...))
}
