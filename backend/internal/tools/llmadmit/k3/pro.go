package k3

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

const ProSuiteID = "k3.1-pro-v1"
const ProModel = "kimi-k3.1-pro"

// ProSuite copies the company catalog. Legacy case IDs, execution and reports remain on k3-v1.
func ProSuite() suite.Suite {
	s := Suite()
	s.ID, s.Name, s.DefaultModel = ProSuiteID, "Kimi K3.1 Pro 准入标准 v1", ProModel
	for i := range s.Cases {
		c := &s.Cases[i]
		switch c.ID {
		case "G2":
			proReplace(c, proAlive, "两次非流式 Chat，有有效响应结构和正文")
		case "F-03":
			proReplace(c, proChatStructure, "解析 Chat JSON，校验 object、首选消息正文与完成原因")
		case "F-04", "M-01":
			proReplace(c, proStream, "接受合法单分片，要求结束原因、非空正文和独立 [DONE] 帧")
		case "F-05":
			proReplace(c, proUsageBoth, "分别检查非流式及流式 usage 三字段和计数一致性")
		case "F-06":
			proReplace(c, proLimitTwice, "使用 max_completion_tokens=32、128，验证实际输出计数不超预算")
		case "M-02":
			proReplace(c, proUsage, "非流式 Chat 结构正确且 usage 三字段存在，输入与输出合计正确")
		case "M-03":
			proReplace(c, proUsageStream, "流式正常结束，结束后最终分片的 usage 三字段与合计正确")
		case "M-05":
			proReplace(c, proLimit, "max_completion_tokens=32，检查实际 completion_tokens 上限，允许正常提前停止")
		case "M-16":
			proReplace(c, func(ctx *suite.CaseCtx) suite.Outcome { return proJSON(ctx, false, false) }, "JSON Object 含 city=北京、数值 temp=26")
		case "M-17":
			proReplace(c, func(ctx *suite.CaseCtx) suite.Outcome { return proJSON(ctx, true, false) }, "strict schema 仅允许 name/temp，必填、类型和值均正确")
		case "M-62":
			proReplace(c, func(ctx *suite.CaseCtx) suite.Outcome { return proJSON(ctx, true, true) }, "流式正常结束，拼接后的 strict JSON 仅含 name=北京、数值 temp=26")
		case "M-20":
			proReplace(c, proNoTools, "none 下有效 Chat、正文非空且没有 tool_calls")
		case "M-21":
			proReplace(c, proRequiredTool, "required 须返回唯一 get_weather 调用，含 ID 及 city=北京")
		case "M-35":
			proReplace(c, proUniqueKeys, "先验证 Chat JSON 合法，再检查是否有重复顶层键")
		case "M-36":
			proReplace(c, proUsage, "使用结构化解析检查正文、完成原因和 usage 真实路径及字段类型")
		case "M-58":
			proReplace(c, proToolLoop, "流式与非流式均验证工具名、ID、参数和模拟回填真值，回传完整 assistant 消息")
		case "M-B1":
			c.Name = "输出完整性（TSV → CSV）"
			proReplace(c, proCompleteOutput, "用短 TSV 确定性样本验证完整 CSV，空文本、前缀、截断不算通过")
		case "M-B7":
			c.Name = "近 1M 上下文头中尾校验"
			proReplace(c, proContext, "校准约 950k 输入，实际 usage ≥900k，头中尾三码全部正确")
		case "M-07", "M-45", "M-46", "M-B5", "M-B6":
			c.Level, c.DefaultSkip = suite.LevelRecord, true
			c.Disabled = true
			proReplace(c, proInactive, "保留用例 ID。现有短预算验证已覆盖核心契约，或旧探针存在高额生成风险")
		case "F-01", "F-02", "M-30", "M-30B", "M-47":
			switch c.ID {
			case "F-01":
				c.Name = "词表计量观察"
			case "F-02":
				c.Name = "模型自报与模板观察"
			case "M-47":
				c.Name = "模型自报观察"
			}
			c.DefaultSkip = true
			proObserve(c)
		case "F-08", "F-09", "M-04", "M-06", "M-15", "M-18", "M-19", "M-23", "M-24", "M-25", "M-27", "M-29", "M-31", "M-38", "M-39", "M-43", "M-44", "M-48", "M-53", "M-55", "M-56", "M-57", "M-B2", "M-B3", "M-B4":
			proObserve(c)
		default:
			if c.Group == suite.GroupLatency {
				proObserve(c)
			}
		}
	}
	return s
}

func proReplace(c *suite.Case, exec func(*suite.CaseCtx) suite.Outcome, rule string) {
	c.Run = exec
	c.Doc.Method = rule
	c.Doc.Expect = rule
	c.Doc.Ref = "K3.1 Pro v1 · 官方协议与项目验收"
}

func proObserve(c *suite.Case) {
	original := c.Run
	caseID := c.ID
	benchmark := c.Group == suite.GroupLatency
	c.Level = suite.LevelRecord
	c.Doc.Expect = "保留请求及可观测的协议状态和指标，作为诊断记录。"
	c.Run = func(ctx *suite.CaseCtx) suite.Outcome {
		out := original(ctx)
		if out.Metrics == nil {
			out.Metrics = map[string]any{}
		}
		out.Metrics["admission_observation"] = true
		switch {
		case benchmark, provenProObservation(caseID, out):
			// Keep the executor's measured outcome for scoring. The suite still
			// treats these cases as observations for the admission verdict.
		case caseID == "M-24" || caseID == "M-B4":
			out.Status = suite.StatusSkipped
			out.Metrics["assessment"] = "inconclusive"
			out.Summary = "证据不足：" + out.Summary
		default:
			out.Status = suite.StatusSkipped
			if out.Metrics["assessment"] != "inconclusive" {
				out.Metrics["assessment"] = "observation"
				out.Summary = "观察：" + out.Summary
			}
		}
		for i := range out.Defects {
			out.Defects[i].Level = "P2"
		}
		return out
	}
}

func provenProObservation(id string, out suite.Outcome) bool {
	switch id {
	case "M-24":
		if len(out.Evidence) != 1 {
			return false
		}
		r := out.Evidence[0].Result
		if _, ok := proEnvelope(r); ok {
			return true
		}
		return r.HTTPStatus == 200 && r.ErrKind == "" && len(toolCallNames(r.Raw)) > 0
	case "M-B4":
		if len(out.Evidence) != 12 {
			return false
		}
		for _, sample := range out.Evidence {
			r := sample.Result
			if r.HTTPStatus != 200 || r.ErrKind != "" || r.Usage == nil || r.Usage.PromptTokens <= 0 {
				return false
			}
		}
		return true
	default:
		return false
	}
}

func proInactive(*suite.CaseCtx) suite.Outcome {
	return suite.Outcome{Status: suite.StatusSkipped, Summary: "此旧探针在 K3.1 Pro 标准中未启用"}
}

func proText(prompt string, budget int) map[string]any {
	return map[string]any{"messages": userMsg(prompt), "max_completion_tokens": budget, "reasoning_effort": "low"}
}

type chatEnvelope struct {
	Object  string `json:"object"`
	Choices []struct {
		Message struct {
			Content *string `json:"content"`
			Role    string  `json:"role"`
		} `json:"message"`
		Finish string `json:"finish_reason"`
	} `json:"choices"`
	Usage *proTokenUsage `json:"usage"`
}

type proTokenUsage struct {
	Input  *int `json:"prompt_tokens"`
	Output *int `json:"completion_tokens"`
	Total  *int `json:"total_tokens"`
}

func (u *proTokenUsage) complete() bool {
	return u != nil && u.Input != nil && u.Output != nil && u.Total != nil && *u.Input > 0 && *u.Output > 0 && *u.Total == *u.Input+*u.Output
}

func proEnvelope(r suite.CallResult) (chatEnvelope, bool) {
	var parsed chatEnvelope
	ok := r.HTTPStatus == 200 && r.ErrKind == "" && json.Unmarshal([]byte(r.Raw), &parsed) == nil && parsed.Object == "chat.completion" && len(parsed.Choices) > 0
	return parsed, ok && parsed.Choices[0].Message.Content != nil && parsed.Choices[0].Finish != ""
}

func proStreamUsage(r suite.CallResult) (*proTokenUsage, bool) {
	if r.HTTPStatus != 200 || r.ErrKind != "" || r.FinishReason == "" {
		return nil, false
	}
	var last struct {
		Choices []json.RawMessage `json:"choices"`
		Usage   *proTokenUsage    `json:"usage"`
	}
	var finished bool
	for _, line := range strings.Split(r.Raw, "\n") {
		field, ok := strings.CutPrefix(strings.TrimSpace(line), "data:")
		if !ok {
			continue
		}
		data := strings.TrimSpace(field)
		if data == "[DONE]" {
			if len(last.Choices) > 0 {
				last.Usage = nil
			}
			return last.Usage, finished
		}
		last.Choices, last.Usage = nil, nil
		if json.Unmarshal([]byte(data), &last) != nil {
			return nil, false
		}
		if len(last.Choices) > 0 {
			finished = true
		}
	}
	return nil, false
}

func proOutcome(ok bool, rule string, r suite.CallResult, evidence ...suite.Evidence) suite.Outcome {
	if ok {
		return pass(rule, nil, evidence...)
	}
	return fail(rule+"未满足", []suite.Defect{{Level: "P1", Expect: rule, Actual: fmt.Sprintf("HTTP %d / finish=%s / error=%s", r.HTTPStatus, r.FinishReason, r.ErrKind), Attribution: "待核对"}}, evidence...)
}

func proAlive(c *suite.CaseCtx) suite.Outcome {
	var evidence []suite.Evidence
	for i := 1; i <= 2; i++ {
		req := proText("请回答 OK", 512)
		r, retries := chat(c, req)
		evidence = append(evidence, ev(fmt.Sprintf("探活 %d", i), req, r, retries))
		_, ok := proEnvelope(r)
		if !ok || strings.TrimSpace(r.Content) == "" {
			return proOutcome(false, "有效 Chat 探活 / 非空正文", r, evidence...)
		}
	}
	return pass("两次探活均取得有效 Chat 正文", nil, evidence...)
}

func proEnvelopeProbe(c *suite.CaseCtx, usage, unique bool) suite.Outcome {
	req := proText("请回复 OK", 256)
	r, retries := chat(c, req)
	parsed, ok := proEnvelope(r)
	rule := "Chat 响应结构完整"
	if usage {
		ok = ok && parsed.Usage.complete()
		rule = "Chat 响应结构与 usage 三字段完整"
	}
	if unique {
		ok = ok && topLevelDuplicateKey(r.Raw) == ""
		rule = "有效 Chat JSON 且顶层无重复键"
	}
	return proOutcome(ok, rule, r, ev(rule, req, r, retries))
}

func proChatStructure(c *suite.CaseCtx) suite.Outcome { return proEnvelopeProbe(c, false, false) }
func proUsage(c *suite.CaseCtx) suite.Outcome         { return proEnvelopeProbe(c, true, false) }
func proUniqueKeys(c *suite.CaseCtx) suite.Outcome    { return proEnvelopeProbe(c, false, true) }

func proStreamProbe(c *suite.CaseCtx, usage bool) suite.Outcome {
	body := proText("请回答 OK", 512)
	body["stream"] = true
	if usage {
		body["stream_options"] = map[string]any{"include_usage": true}
	}
	r, retries := chat(c, body)
	final, ok := proStreamUsage(r)
	rule := "SSE 正常终止且正文非空"
	if usage {
		ok = ok && final.complete()
		rule = "SSE 正常终止且末包 usage 完整"
	} else {
		ok = ok && strings.TrimSpace(r.Content) != ""
	}
	return proOutcome(ok, rule, r, ev(rule, body, r, retries))
}

func proStream(c *suite.CaseCtx) suite.Outcome      { return proStreamProbe(c, false) }
func proUsageStream(c *suite.CaseCtx) suite.Outcome { return proStreamProbe(c, true) }
func proUsageBoth(c *suite.CaseCtx) suite.Outcome {
	a, b := proUsage(c), proUsageStream(c)
	if a.Status == suite.StatusPassed && b.Status == suite.StatusPassed {
		return pass("流式与非流式计量均完整", nil, append(a.Evidence, b.Evidence...)...)
	}
	return fail("至少一路计量不完整", append(a.Defects, b.Defects...), append(a.Evidence, b.Evidence...)...)
}

func proBudget(c *suite.CaseCtx, limits ...int) suite.Outcome {
	var evidence []suite.Evidence
	for _, n := range limits {
		body := proText("请详细列出 100 条整理资料的建议。", n)
		r, retries := chat(c, body)
		rule := fmt.Sprintf("completion_tokens 不超过请求预算 %d", n)
		evidence = append(evidence, ev(rule, body, r, retries))
		parsed, ok := proEnvelope(r)
		if !ok && r.FinishReason == "length" && r.HTTPStatus == 200 && r.ErrKind == "" && parsed.Object == "chat.completion" && len(parsed.Choices) > 0 {
			ok = parsed.Choices[0].Message.Role == "assistant"
		}
		accounted := parsed.Usage.complete() && *parsed.Usage.Output <= n
		if !ok || !accounted || (r.FinishReason != "length" && r.FinishReason != "stop") {
			return proOutcome(false, rule, r, evidence...)
		}
	}
	return pass("实际输出计数保持在预算内", nil, evidence...)
}
func proLimit(c *suite.CaseCtx) suite.Outcome      { return proBudget(c, 32) }
func proLimitTwice(c *suite.CaseCtx) suite.Outcome { return proBudget(c, 32, 128) }

func proJSON(c *suite.CaseCtx, strict, stream bool) suite.Outcome {
	field := "city"
	mode := map[string]any{"type": "json_object"}
	if strict {
		field = "name"
		mode = map[string]any{"type": "json_schema", "json_schema": map[string]any{"name": "city", "strict": true, "schema": map[string]any{
			"type": "object", "properties": map[string]any{"name": map[string]any{"type": "string"}, "temp": map[string]any{"type": "number"}},
			"required": []string{"name", "temp"}, "additionalProperties": false,
		}}}
	}
	req := proText(fmt.Sprintf("用 JSON 对象输出 %s=北京，数值 temp=26。", field), 1024)
	req["response_format"] = mode
	if stream {
		req["stream"] = true
	}
	r, retries := chat(c, req)
	_, ok := proEnvelope(r)
	if stream {
		_, ok = proStreamUsage(r)
	}
	var fields map[string]any
	valid := json.Unmarshal([]byte(r.Content), &fields) == nil && fields[field] == "北京" && fields["temp"] == float64(26)
	return proOutcome(ok && valid && (!strict || len(fields) == 2), "JSON 字段、类型和值正确", r, ev("结构化正文", req, r, retries))
}

func proToolBody(choice string) map[string]any {
	body := proText("查询北京天气。", 1024)
	body["tool_choice"] = choice
	body["tools"] = weatherTools()
	return body
}

func proToolCall(r suite.CallResult) bool {
	if r.HTTPStatus != 200 || r.ErrKind != "" || r.FinishReason != "tool_calls" || len(r.ToolCalls) != 1 {
		return false
	}
	call := r.ToolCalls[0]
	var args map[string]any
	return call.ID != "" && call.Name == "get_weather" && json.Unmarshal([]byte(call.Arguments), &args) == nil && len(args) == 1 && args["city"] == "北京"
}

func proNoTools(c *suite.CaseCtx) suite.Outcome {
	req := proToolBody("none")
	r, retries := chat(c, req)
	_, ok := proEnvelope(r)
	return proOutcome(ok && strings.TrimSpace(r.Content) != "" && len(r.ToolCalls) == 0, "none 只返回正文", r, ev("none", req, r, retries))
}

func proRequiredTool(c *suite.CaseCtx) suite.Outcome {
	req := proToolBody("required")
	r, retries := chat(c, req)
	return proOutcome(proToolCall(r), "调用 get_weather 且 ID 和 city=北京 正确", r, ev("required", req, r, retries))
}

func proToolLoop(c *suite.CaseCtx) suite.Outcome {
	var evidence []suite.Evidence
	for _, stream := range []bool{false, true} {
		req := proToolBody("required")
		req["stream"] = stream
		req["messages"] = userMsg("查询北京天气。收到工具结果后只输出其中的校验码。")
		r, retries := chat(c, req)
		evidence = append(evidence, ev("工具首轮", req, r, retries))
		if !proToolCall(r) {
			return proOutcome(false, "工具名、调用 ID 及参数正确", r, evidence...)
		}
		call := r.ToolCalls[0]
		assistant := assistantToolCall(call)
		assistant["content"], assistant["reasoning_content"] = r.Content, r.Reasoning
		if stream {
			if _, ok := proStreamUsage(r); !ok {
				return proOutcome(false, "工具首轮 SSE 完整", r, evidence...)
			}
		} else {
			var envelope struct {
				Choices []struct {
					Message map[string]any `json:"message"`
				} `json:"choices"`
			}
			if json.Unmarshal([]byte(r.Raw), &envelope) != nil || len(envelope.Choices) == 0 || envelope.Choices[0].Message == nil {
				return proOutcome(false, "首轮助手消息可回传", r, evidence...)
			}
			assistant = envelope.Choices[0].Message
		}
		code := nonce()
		second := proToolBody("none")
		second["messages"] = append(userMsg("查询北京天气。收到工具结果后只输出其中的校验码。"), assistant, toolResultMessage(call, "北京：晴。校验码："+code))
		second["stream"] = stream
		r, retries = chat(c, second)
		evidence = append(evidence, ev("工具结果回传", second, r, retries))
		_, ok := proEnvelope(r)
		if stream {
			_, ok = proStreamUsage(r)
		}
		if !ok || len(r.ToolCalls) != 0 || strings.TrimSpace(r.Content) != code {
			return proOutcome(false, "回传后的最终正文是工具校验码", r, evidence...)
		}
	}
	return pass("流式与非流式工具闭环均返回正确校验码", nil, evidence...)
}

func proCompleteOutput(c *suite.CaseCtx) suite.Outcome {
	body := proText("把以下 TSV 原样转为 CSV，只输出 CSV：\nid\tname\n1\t北京\n2\t上海\n3\t南京", 1024)
	body["stream"] = true
	r, retries := chat(c, body)
	_, ok := proStreamUsage(r)
	contents := strings.ReplaceAll(strings.TrimSpace(r.Content), "\r\n", "\n")
	return proOutcome(ok && r.FinishReason == "stop" && contents == "id,name\n1,北京\n2,上海\n3,南京", "完整 CSV 与确定性样本一致", r, ev("短 CSV", body, r, retries))
}

func proContextFixture(raw string, codes [3]string) string {
	chars := []rune(raw)
	mid := len(chars) / 2
	return "请从下文找出三个标记 A、B、C 的值，按顺序仅用半角逗号连接输出。\n标记 A=" + codes[0] + "\n" +
		string(chars[:mid]) + "\n标记 B=" + codes[1] + "\n" + string(chars[mid:]) + "\n标记 C=" + codes[2] + "\n输出 A,B,C 对应的三个值。"
}

func proContext(c *suite.CaseCtx) suite.Outcome {
	text, calibrated, err := fillPrompt(c, 950_000)
	if err != nil {
		return fail("上下文语料校准失败", nil)
	}
	codes := [3]string{nonce(), nonce(), nonce()}
	prompt := proContextFixture(text, codes)
	body := proText(prompt, 1024)
	r, retries := chatTimeout(c, body, suite.TimeoutOutput)
	received := 0
	if r.Usage != nil {
		received = r.Usage.PromptTokens
	}
	fragments := strings.Split(strings.TrimSpace(r.Content), ",")
	for i := range fragments {
		fragments[i] = strings.TrimSpace(fragments[i])
	}
	expected := strings.Join(codes[:], ",")
	hash := fmt.Sprintf("%x", sha256.Sum256([]byte(prompt)))
	_, ok := proEnvelope(r)
	out := proOutcome(ok && received >= 900_000 && strings.Join(fragments, ",") == expected, "至少 900k 输入已记录，且头中尾三码正确", r, ev("长输入摘要", map[string]any{
		"prompt_sha256": hash, "prompt_bytes": strconv.Itoa(len(prompt)), "expected_markers": codes, "max_completion_tokens": 1024, "reasoning_effort": "low",
	}, r, retries))
	out.Metrics = map[string]any{"calibrated_input_tokens": calibrated, "prompt_tokens": received, "prompt_sha256": hash}
	if out.Status == suite.StatusFailed && len(out.Defects) > 0 {
		out.Defects[0].Level = "P3"
	}
	return out
}
