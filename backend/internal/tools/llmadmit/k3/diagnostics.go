package k3

import (
	"encoding/json"
	"fmt"
	"maps"
	"strings"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

const K3V2SuiteID = "k3-v2"
const ProV22SuiteID = "k3.1-pro-v2.2"

func IsK3Suite(id string) bool { return id == "k3-v1" || id == K3V2SuiteID }

func K3V2Suite() suite.Suite {
	return diagnosticSuite(Suite(), K3V2SuiteID, "Kimi K3", false)
}

func ProV22Suite() suite.Suite {
	return diagnosticSuite(ProV21Suite(), ProV22SuiteID, "Kimi K3.1 Pro", true)
}

func diagnosticSuite(s suite.Suite, id, name string, pro bool) suite.Suite {
	s.ID, s.Name = id, name
	for i := range s.Cases {
		c := &s.Cases[i]
		switch c.ID {
		case "M-01", "M-03":
			usage := c.ID == "M-03"
			c.Run = func(ctx *suite.CaseCtx) suite.Outcome { return auditStream(ctx, pro, usage) }
			c.Doc.Method = "使用短提示执行一次流式请求，按 SSE 事件检查响应。"
			c.Doc.Expect = "具备完成原因和 DONE；流中无错误、坏帧或终态后的异常数据。计量用例检查有效的终态用量。"
		case "M-43":
			c.Run = withMalformedMessages(c.Run, pro)
			c.Doc.Method += " 同线路追加 messages 缺失、空数组和错误类型的请求。"
			c.Doc.Expect += " 区分结构化 4xx、非 JSON 错误、限流、服务错误和未拒绝；作为观察。"
		case "M-06":
			if pro {
				original := c.Run
				c.Run = func(ctx *suite.CaseCtx) suite.Outcome {
					out := original(ctx)
					out.Summary = "并传两个预算字段，只记录实际响应，不能确认任一字段是否被忽略"
					return out
				}
				c.Doc.Expect = "记录 HTTP、用量和结束原因；并传两个预算字段的单次结果不用于判断哪个字段生效。"
			}
		case "M-58":
			c.Run = withWrongToolID(c.Run)
			c.Doc.Method += " 合法闭环完成后，在原非流式回放中分别改错和删除工具结果 ID。"
			c.Doc.Expect += " 负例单独记录，保留正向闭环裁决。"
		case "M-39", "M-55", "M-56", "M-57":
			caseID := c.ID
			c.Run = func(ctx *suite.CaseCtx) suite.Outcome { return auditCache(ctx, caseID, pro) }
			c.Doc.Expect = "分别记录字段缺失、零值、写入、命中与冲突。1h 测分档首写及立即重发命中，留存时间待独立验证。"
		case "M-30":
			c.Run = withVideoOrder(c.Run, pro)
			c.Doc.Method += " 声明支持视频时，以两段反序颜色视频验证跨帧理解。"
			c.Doc.Expect += " 时间序列结果单独记录，辨认差异待官方校准。"
		default:
			continue
		}
		c.Doc.Ref = "准入协议与证据增强"
	}
	if pro {
		for i := range s.Cases {
			c := &s.Cases[i]
			if CustomerEvidenceCase(c.ID) {
				id, original := c.ID, c.Run
				c.Run = func(ctx *suite.CaseCtx) suite.Outcome { return applyCustomerRating(original(ctx), id) }
				switch id {
				case "F-08":
					c.Doc.Expect = "合法固定采样参数返回完整正文；偏离参数接受、忽略或拒绝单独记录。"
				case "F-09":
					c.Doc.Expect = "对照有效、旧开关被结构化拒绝或关闭请求仍有推理证据。仅缺推理字段待核实。"
				case "M-04":
					c.Doc.Expect = "输出用量不得超过 max_tokens=32（含推理）。预算内截断通过，超限失败，自然结束且未超限待核实。"
				case "M-15":
					c.Doc.Expect = "记录拒绝、接受和截断。HTTP 200 不证明 medium 生效，也不作为硬性失败。"
				case "M-19":
					c.Doc.Expect = "若 auto 返回调用，须为已声明工具，含 ID、有效 JSON 参数及 tool_calls 完成原因。直接回答待核实。"
				case "M-23":
					c.Doc.Expect = "旧数组请求的接受或拒绝只作留档，不能据 HTTP 状态确认工具子集约束生效。"
				case "M-25":
					c.Run = func(ctx *suite.CaseCtx) suite.Outcome { return applyCustomerRating(proToolErrorRecovery(ctx), "M-25") }
					c.Doc.Method = "取得真实工具调用，回传完整助手消息及与调用 ID 匹配的工具错误。"
					c.Doc.Expect = "匹配 ID 的工具错误回传后返回完整最终正文；上游限流、失败或截断需另行核实。"
				case "M-27":
					c.Doc.Expect = "区分未声明函数被拒、思考模式限制指定工具及实际发起未声明调用；只收到思考模式限制时，函数名校验待核实。"
				case "M-43":
					c.Doc.Expect = "拒绝无效模型，畸形 messages 返回结构化参数错误。限流、服务错误或无法归因的回包待核实。"
				case "M-44":
					c.Doc.Expect = "核对无效模型的结构化错误体是否含原标准列出的网关指纹，无可用错误体时待核实。"
				case "M-53":
					c.Doc.Expect = "非默认参数的接受、拒绝和计量单独留档。HTTP 200 本身不能证明非默认值生效。"
				}
			}
		}
	}
	s.Cases = append(s.Cases, customerRegressionCases(pro)...)
	return s
}

func auditStream(c *suite.CaseCtx, pro, usage bool) suite.Outcome {
	body := map[string]any{"messages": userMsg("请简短回答：你好"), "max_tokens": 512, "stream": true}
	if pro {
		body = proText("请简短回答：你好", 512)
		body["stream"] = true
	}
	if usage {
		body["stream_options"] = map[string]any{"include_usage": true}
	}
	r := c.Client.ChatStreamAudit(c, c.Target, body)
	e := ev("SSE 终态", body, r, 0)
	a := r.StreamAudit
	if unavailableResponse(r) && (a == nil || len(a.Issues) == 0) {
		return pendingAudit("流式请求未取得完整证据", e)
	}
	if a == nil {
		return protocolFailure("未收到有效 SSE 响应", e)
	}
	issues := append([]string(nil), a.Issues...)
	if !a.Finished || !a.Done {
		issues = append(issues, "缺少 finish_reason 或 DONE")
	}
	if strings.TrimSpace(r.Content) == "" && !usage {
		issues = append(issues, "正文为空")
	}
	if usage {
		var u proTokenUsage
		if json.Unmarshal(a.FinalUsage, &u) != nil || (pro && !u.complete()) || (!pro && (u.Total == nil || *u.Total <= 0)) {
			issues = append(issues, "缺少有效的终态 usage")
		}
	}
	if len(issues) > 0 {
		return protocolFailure(strings.Join(issues, "；"), e)
	}
	summary := "SSE 正常完成"
	if !a.TailChecked {
		summary += "；DONE 后连接未及时关闭，尾部证据不足"
	}
	return pass(summary, map[string]any{"tail_checked": a.TailChecked}, e)
}

func pendingAudit(summary string, evidence ...suite.Evidence) suite.Outcome {
	return suite.Outcome{Status: suite.StatusSkipped, Summary: "证据不足：" + summary, Metrics: map[string]any{"assessment": "inconclusive"}, Evidence: evidence}
}

func protocolFailure(summary string, evidence ...suite.Evidence) suite.Outcome {
	return fail(summary, []suite.Defect{{Level: "P1", Expect: "响应协议及计量证据一致", Actual: summary, Attribution: "待核对"}}, evidence...)
}

func unavailableResponse(r suite.CallResult) bool {
	return r.HTTPStatus == 0 || r.HTTPStatus == 429 || r.HTTPStatus >= 500 || r.ErrKind == "transport"
}

func negativeObservation(r suite.CallResult) string {
	var root map[string]json.RawMessage
	object := json.Unmarshal([]byte(r.Raw), &root) == nil && root != nil
	var apiError struct {
		Message string `json:"message"`
	}
	structured := object && json.Unmarshal(root["error"], &apiError) == nil && strings.TrimSpace(apiError.Message) != ""
	if r.HTTPStatus == 0 || r.ErrKind == "transport" {
		return "无可用响应，传输失败或超时"
	}
	kind := "非 JSON 错误页"
	if object {
		kind = "JSON 响应缺少标准错误消息"
	}
	if structured {
		kind = "结构化错误"
	}
	switch {
	case r.HTTPStatus == 429:
		return "HTTP 429 限流 · " + kind
	case r.HTTPStatus >= 500:
		return fmt.Sprintf("HTTP %d 服务错误 · %s", r.HTTPStatus, kind)
	case r.HTTPStatus >= 400:
		return fmt.Sprintf("HTTP %d 拒绝 · %s", r.HTTPStatus, kind)
	case r.HTTPStatus >= 200 && r.HTTPStatus < 300 && structured:
		return fmt.Sprintf("HTTP %d 返回结构化错误", r.HTTPStatus)
	case r.HTTPStatus >= 200 && r.HTTPStatus < 300:
		return fmt.Sprintf("HTTP %d 未显示拒绝", r.HTTPStatus)
	default:
		return fmt.Sprintf("HTTP %d 无法验证错误契约", r.HTTPStatus)
	}
}

func appendObservation(out *suite.Outcome, key string, items []string) {
	if len(items) == 0 {
		return
	}
	if out.Metrics == nil {
		out.Metrics = map[string]any{}
	}
	out.Metrics[key] = items
	out.Summary += "；观察：" + strings.Join(items, "；")
}

func withMalformedMessages(run func(*suite.CaseCtx) suite.Outcome, pro bool) func(*suite.CaseCtx) suite.Outcome {
	return func(c *suite.CaseCtx) suite.Outcome {
		out := run(c)
		var notes []string
		for _, probe := range []struct {
			label string
			value any
		}{{"messages 缺失", nil}, {"messages 空数组", []any{}}, {"messages 错误类型", "not-an-array"}} {
			if sControlled(c) || c.Err() != nil {
				break
			}
			body := map[string]any{"max_tokens": 64}
			if pro {
				body = map[string]any{"max_completion_tokens": 64, "reasoning_effort": "low"}
			}
			if probe.value != nil {
				body["messages"] = probe.value
			}
			r := c.Client.Chat(c, c.Target, body, suite.TimeoutNormal)
			out.Evidence = append(out.Evidence, ev(probe.label, body, r, 0))
			notes = append(notes, probe.label+" "+negativeObservation(r))
		}
		appendObservation(&out, "malformed_messages", notes)
		if out.Status == suite.StatusSkipped && len(notes) > 0 {
			out.Metrics["assessment"] = "observation"
		}
		return out
	}
}

func withWrongToolID(run func(*suite.CaseCtx) suite.Outcome) func(*suite.CaseCtx) suite.Outcome {
	return func(c *suite.CaseCtx) suite.Outcome {
		out := run(c)
		if out.Status != suite.StatusPassed {
			return out
		}
		var original map[string]any
		var messages []any
		for _, evidence := range out.Evidence {
			var request map[string]any
			if json.Unmarshal([]byte(evidence.Request), &request) != nil || request["stream"] == true || request["tool_choice"] != "none" {
				continue
			}
			list, _ := request["messages"].([]any)
			if len(list) > 0 {
				original, messages = request, list
				break
			}
		}
		if len(messages) == 0 {
			appendObservation(&out, "tool_id_diagnostics", []string{"无可复用的非流式工具回传证据"})
			return out
		}
		last, _ := messages[len(messages)-1].(map[string]any)
		id, _ := last["tool_call_id"].(string)
		if last["role"] != "tool" || id == "" {
			appendObservation(&out, "tool_id_diagnostics", []string{"缺少有效的工具回传 ID"})
			return out
		}
		var notes []string
		for _, mismatch := range []bool{true, false} {
			if sControlled(c) || c.Err() != nil {
				break
			}
			body := maps.Clone(original)
			tool := maps.Clone(last)
			label := "缺失工具结果 ID"
			if mismatch {
				label = "工具结果 ID 错配"
				tool["tool_call_id"] = "call_" + nonce()
			} else {
				delete(tool, "tool_call_id")
			}
			body["messages"] = append(append([]any(nil), messages[:len(messages)-1]...), tool)
			r := c.Client.Chat(c, c.Target, body, suite.TimeoutNormal)
			out.Evidence = append(out.Evidence, ev(label, body, r, 0))
			notes = append(notes, label+" "+negativeObservation(r))
		}
		appendObservation(&out, "tool_id_diagnostics", notes)
		return out
	}
}
