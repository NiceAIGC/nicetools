package k3

import (
	"encoding/json"
	"fmt"
	"strings"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

func completeChatText(r suite.CallResult) bool {
	return r.HTTPStatus == 200 && r.ErrKind == "" && r.FinishReason == "stop" && strings.TrimSpace(r.Content) != ""
}

func CustomerEvidenceCase(id string) bool {
	switch id {
	case "F-08", "F-09", "M-04", "M-15", "M-19", "M-23", "M-25", "M-27", "M-43", "M-44", "M-53":
		return true
	}
	return false
}

// RateArchivedCustomerEvidence restores the normalized reasoning counter written
// by older reports. Live responses still use their wire protocol's Usage parser.
func RateArchivedCustomerEvidence(id, raw string) (string, string) {
	var saved []suite.Evidence
	if json.Unmarshal([]byte(raw), &saved) != nil {
		return "", ""
	}
	if id == "F-09" {
		var normalized []struct {
			Result struct {
				Usage struct {
					ReasoningTokens int `json:"reasoning_tokens"`
				} `json:"usage"`
			} `json:"result"`
		}
		if json.Unmarshal([]byte(raw), &normalized) == nil && len(normalized) == len(saved) {
			for i := range saved {
				if u := saved[i].Result.Usage; u != nil && u.ReasoningTokens == 0 {
					u.ReasoningTokens = normalized[i].Result.Usage.ReasoningTokens
				}
			}
		}
	}
	return RateCustomerEvidence(id, saved)
}

// RateCustomerEvidence applies the same checks to stored and new requests.
func RateCustomerEvidence(id string, evidence []suite.Evidence) (status, reason string) {
	if len(evidence) == 0 {
		return "", ""
	}
	first := evidence[0].Result
	switch id {
	case "F-08":
		if evidence[0].Label != "合法固定采样参数" {
			return "", ""
		}
		if completeChatText(first) {
			return suite.StatusPassed, "官方固定采样参数取得完整正文；偏离参数的接受、忽略或拒绝单独记录"
		}
		return "inconclusive", "参考组未取得完整正文，无法验证固定采样参数"
	case "F-09":
		if len(evidence) != 2 || evidence[0].Label != "thinking.disabled" {
			return "inconclusive", "缺少思考关闭请求或未传开关的对照"
		}
		normal := evidence[1].Result
		if completeChatText(normal) && ((completeChatText(first) && (usageReasoning(first) > 0 || first.Reasoning != "")) ||
			(first.HTTPStatus == 400 && strings.Contains(negativeObservation(first), "结构化错误"))) {
			return suite.StatusPassed, "有效对照下，旧开关被拒或仍可观察到推理，符合常开思考"
		}
		return "inconclusive", "未取得成对的完整推理证据；缺推理字段无法证明已关闭"
	case "M-19":
		if first.HTTPStatus != 200 || first.ErrKind != "" {
			return "inconclusive", "auto 未取得有效 Chat 响应，无法验证调用结构"
		}
		if len(first.ToolCalls) == 0 {
			return "inconclusive", "auto 可直接回答；本次未产生工具调用，无法验证调用结构"
		}
		for _, call := range first.ToolCalls {
			var args map[string]any
			if first.FinishReason != "tool_calls" || call.ID == "" || call.Name != "get_weather" ||
				json.Unmarshal([]byte(call.Arguments), &args) != nil || args == nil {
				return suite.StatusFailed, "已返回工具调用，但完成原因、调用 ID、声明的工具名或 JSON 参数不符合契约"
			}
		}
		return suite.StatusPassed, "已验证 auto 返回声明的工具、调用 ID 和可解析的 JSON 参数"
	case "M-25":
		if evidence[0].Label == "工具错误恢复首轮" {
			if len(evidence) != 2 || evidence[1].Label != "tool 回传 ERROR" {
				return "", ""
			}
			final := evidence[1].Result
			if completeChatText(final) && len(final.ToolCalls) == 0 {
				return suite.StatusPassed, "回传真实助手消息及匹配 ID 的工具错误后，Chat 返回完整最终正文"
			}
			if final.HTTPStatus == 200 && final.ErrKind == "" && final.FinishReason == "stop" && !completeChatText(final) {
				return suite.StatusFailed, "工具错误回传后，响应声明正常结束但没有最终正文"
			}
			return "inconclusive", fmt.Sprintf("回传真实工具历史后未取得完整最终正文（HTTP %d，结束原因 %q）", final.HTTPStatus, final.FinishReason)
		}
		if evidence[0].Label != "tool 回传 ERROR" || !completeChatText(first) || len(first.ToolCalls) != 0 {
			return "inconclusive", "没有完整最终正文；旧合成工具历史缺少完整助手推理，不能将拒绝归因为恢复失败"
		}
		return suite.StatusPassed, "匹配 ID 的工具错误回传后，Chat 正常返回最终正文"
	case "M-43":
		if evidence[0].Label == "无效模型" && completeChatText(first) {
			return suite.StatusFailed, "不存在的模型 ID 仍返回成功的 Chat 正文"
		}
		if len(evidence) != 4 || evidence[0].Label != "无效模型" ||
			(evidence[0].Result.HTTPStatus != 400 && evidence[0].Result.HTTPStatus != 404) {
			return "inconclusive", "无效模型拒绝或三种 messages 负例的证据不全"
		}
		for i, label := range []string{"messages 缺失", "messages 空数组", "messages 错误类型"} {
			probe := evidence[i+1]
			r := probe.Result
			if probe.Label != label {
				return "inconclusive", "负例与留档请求无法逐项对应"
			}
			if completeChatText(r) && label != "messages 空数组" {
				return suite.StatusFailed, label + "仍返回成功的 Chat 正文"
			}
			if (r.HTTPStatus != 400 && r.HTTPStatus != 422) || !strings.Contains(negativeObservation(r), "结构化错误") {
				return "inconclusive", fmt.Sprintf("%s 未取得可归因的结构化参数错误（HTTP %d）", label, r.HTTPStatus)
			}
		}
		return suite.StatusPassed, "无效模型被拒，三种畸形 messages 均得到结构化参数错误"
	case "M-04":
		if evidence[0].Label != "max_tokens=32" || first.HTTPStatus != 200 || first.ErrKind != "" ||
			first.Usage == nil || first.Usage.CompletionTokens <= 0 {
			return "inconclusive", "缺少可对应 max_tokens=32 的有效输出用量，无法核对预算"
		}
		if used := first.Usage.CompletionTokens; used > 32 {
			return suite.StatusFailed, fmt.Sprintf("输出用量 %d tokens 超过 max_tokens=32（预算包含推理）", used)
		}
		if first.FinishReason == "length" {
			return suite.StatusPassed, fmt.Sprintf("在预算内截断，输出用量 %d / 32 tokens", first.Usage.CompletionTokens)
		}
		return "inconclusive", "用量未超限，但本次未触发截断，尚未验证预算是否生效"
	case "M-15":
		if ComparisonParameterRejection(id, first) != "" {
			return "inconclusive", "该端拒绝 medium；官方留档曾返回 200，需复核兼容性差异，不能据此判断实际档位"
		}
		return "inconclusive", "官方实测 medium 也可返回 200 并截断；单次回包无法确认实际推理档位"
	case "M-23":
		return "inconclusive", "旧 allowed_tools 使用数组形态，尚未按新请求结构验证指定子集"
	case "M-27":
		switch ComparisonParameterRejection(id, first) {
		case "未声明函数":
			return suite.StatusPassed, "结构化错误明确拒绝未声明的函数"
		case "思考模式与指定工具不兼容":
			return "inconclusive", "请求被思考模式的指定工具限制拒绝，未验证函数名是否已声明"
		}
		if first.HTTPStatus == 200 {
			for _, name := range toolCallNames(first.Raw) {
				if name == "not_exist_fn" {
					return suite.StatusFailed, "响应实际生成了未声明函数 not_exist_fn 的调用"
				}
			}
		}
		return "inconclusive", "官方在常开思考下拒绝指定工具；该回包未证明未声明函数被调用或正确拒绝"
	case "M-44":
		if evidence[0].Label != "错误体" || (first.HTTPStatus != 400 && first.HTTPStatus != 404) ||
			!strings.Contains(negativeObservation(first), "结构化错误") {
			return "inconclusive", "未取得无效模型触发的结构化错误体，无法核对网关指纹"
		}
		if fp := errorFingerprint(first.Raw); fp != "" {
			return suite.StatusFailed, "错误体含标准列出的网关指纹：" + fp
		}
		return suite.StatusPassed, "无效模型的结构化错误体未出现标准列出的网关指纹"
	case "M-53":
		return "inconclusive", "非默认参数被接受，但不能据 HTTP 200 区分忽略和生效；seed/logprobs 也需按协议分别判断"
	}
	return "", ""
}

// ComparisonParameterRejection recognises a refusal attributable to the probe,
// rather than a generic gateway, authentication, or upstream error.
func ComparisonParameterRejection(id string, r suite.CallResult) string {
	if r.HTTPStatus != 400 && r.HTTPStatus != 422 {
		return ""
	}
	var response struct {
		Error struct {
			Code, Param, Message string
		}
	}
	if json.Unmarshal([]byte(r.Raw), &response) != nil || strings.TrimSpace(response.Error.Message) == "" {
		return ""
	}
	reason := strings.ToLower(strings.Join([]string{response.Error.Code, response.Error.Param, response.Error.Message}, " "))
	switch id {
	case "M-15":
		if strings.Contains(reason, "reasoning_effort") || strings.Contains(reason, "medium") {
			return "未定义推理档位"
		}
	case "M-27":
		if strings.Contains(reason, "tool_choice") && strings.Contains(reason, "incompatible") && strings.Contains(reason, "thinking") {
			return "思考模式与指定工具不兼容"
		}
		if strings.Contains(reason, "not_exist_fn") || strings.Contains(reason, "unknown function") ||
			strings.Contains(reason, "undeclared function") {
			return "未声明函数"
		}
	}
	return ""
}

func applyCustomerRating(out suite.Outcome, id string) suite.Outcome {
	status, reason := RateCustomerEvidence(id, out.Evidence)
	if status == "" {
		return out
	}
	if out.Metrics == nil {
		out.Metrics = map[string]any{}
	}
	out.Metrics["assessment_reason"] = reason
	switch status {
	case suite.StatusPassed:
		out.Status = status
		delete(out.Metrics, "assessment")
	case suite.StatusFailed:
		out.Status = status
		delete(out.Metrics, "assessment")
		out.Defects = append(out.Defects, suite.Defect{Level: "P2", Expect: "Chat 请求与响应符合用例契约", Actual: reason, Attribution: "待核对"})
	default:
		out.Status = suite.StatusSkipped
		out.Metrics["assessment"] = "inconclusive"
		switch id {
		case "M-15", "M-23", "M-27", "M-53":
			out.Defects = nil
			out.Summary = reason
			return out
		}
	}
	if out.Summary == "" {
		out.Summary = reason
	} else {
		out.Summary = reason + "；" + out.Summary
	}
	return out
}
