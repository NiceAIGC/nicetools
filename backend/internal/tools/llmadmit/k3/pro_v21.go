package k3

import (
	"fmt"
	"strings"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

const ProV21SuiteID = "k3.1-pro-v2.1"

// ProV21Suite layers the calibrated cases over v2 without changing the
// definitions used by existing v2 reports and retests.
func ProV21Suite() suite.Suite {
	s := ProV2Suite()
	s.ID, s.Name = ProV21SuiteID, "Kimi K3.1 Pro 准入标准 v2.1"
	for i := range s.Cases {
		c := &s.Cases[i]
		switch c.ID {
		case "M-12":
			c.Run = proEffortV21
			c.Doc.Expect = "HTTP 200 且三档各有推理正文或正的推理用量；无推理证据且输出截断时待复核，不设固定 Token 或答案。"
		case "M-15":
			c.Run = proEffortInvalidV21
			c.Doc.Expect = "仅观察 medium 请求是否被接受。HTTP 200 可以伴随截断；接受本身不能证明档位生效。"
		case "M-18":
			c.Run = proPlainTextV21
			c.Doc.Expect = "text 返回有效 Chat 和非空正文；达到输出上限且尚无正文时待复核。"
		case "F-08":
			c.Run = proSamplingV21
			c.Doc.Expect = "逐项观察固定值组合与偏离值。区分 HTTP 接受、拒绝、上游异常和传输失败；不设固定状态码门槛。"
		default:
			continue
		}
		c.Doc.Ref = "K3.1 Pro v2.1 · 官方短用例校准"
	}
	return s
}

func proEffortV21(c *suite.CaseCtx) suite.Outcome {
	out := proEffortV2(c)
	var defects []suite.Defect
	inconclusive := false
	var details []string
	for _, ev := range out.Evidence {
		r := ev.Result
		hasText := strings.TrimSpace(r.Reasoning) != ""
		hasUsage := r.Usage != nil && r.Usage.ReasoningTokens > 0
		switch {
		case r.HTTPStatus != 200 || r.ErrKind != "":
			details = append(details, ev.Label+" "+proProbeObservation(r))
			defects = append(defects, proEffortDefect(ev.Label, proProbeObservation(r)))
		case hasText && hasUsage:
			details = append(details, ev.Label+" 推理正文和用量均可观测")
		case hasText:
			details = append(details, ev.Label+" 仅有推理正文")
		case hasUsage:
			details = append(details, ev.Label+" 仅有推理用量")
		case proValidLength(r):
			details = append(details, ev.Label+" 输出截断，推理证据不足")
			inconclusive = true
		default:
			details = append(details, ev.Label+" 缺少推理正文和用量")
			defects = append(defects, proEffortDefect(ev.Label, "缺少推理正文和用量"))
		}
	}
	out.Summary = strings.Join(details, "；")
	out.Defects = defects
	switch {
	case len(defects) > 0:
		out.Status = suite.StatusFailed
	case inconclusive:
		out.Status = suite.StatusSkipped
	default:
		out.Status = suite.StatusPassed
	}
	return out
}

func proEffortDefect(effort, actual string) suite.Defect {
	return suite.Defect{Level: "P1", Expect: effort + " 有可观测推理", Actual: actual, Attribution: "待核对"}
}

func proEffortInvalidV21(c *suite.CaseCtx) suite.Outcome {
	out := proEffortInvalidV2(c)
	out.Summary = "medium " + proProbeObservation(out.Evidence[0].Result)
	if r := out.Evidence[0].Result; r.HTTPStatus == 200 && r.ErrKind == "" {
		out.Summary += "；实际档位是否生效待验证"
	}
	return out
}

func proPlainTextV21(c *suite.CaseCtx) suite.Outcome {
	out := proPlainText(c)
	r := out.Evidence[0].Result
	if strings.TrimSpace(r.Content) == "" && proValidLength(r) {
		out.Status = suite.StatusSkipped
		out.Summary = "输出达到预算且尚无正文，纯文本能力待复核"
		out.Defects = nil
	}
	return out
}

func proValidLength(r suite.CallResult) bool {
	parsed, _ := proEnvelope(r)
	if r.HTTPStatus != 200 || r.ErrKind != "" || parsed.Object != "chat.completion" || len(parsed.Choices) == 0 {
		return false
	}
	first := parsed.Choices[0]
	return first.Finish == "length" && (first.Message.Role == "assistant" || first.Message.Content != nil)
}

func proSamplingV21(c *suite.CaseCtx) suite.Outcome {
	out := proSamplingV2(c)
	details := make([]string, 0, len(out.Evidence))
	for _, ev := range out.Evidence {
		details = append(details, ev.Label+" "+proProbeObservation(ev.Result))
	}
	out.Summary = strings.Join(details, "；")
	return out
}

func proProbeObservation(r suite.CallResult) string {
	switch {
	case r.ErrKind == "transport" || r.HTTPStatus == 0:
		return "未取得 HTTP 响应（传输失败或超时）"
	case r.HTTPStatus == 200 && r.ErrKind == "":
		if r.FinishReason == "length" {
			return "HTTP 200 接受，输出截断"
		}
		return "HTTP 200 接受"
	case r.HTTPStatus == 400 || r.HTTPStatus == 422:
		return fmt.Sprintf("HTTP %d 请求被拒", r.HTTPStatus)
	case r.HTTPStatus == 429:
		return "HTTP 429 限流"
	default:
		return fmt.Sprintf("HTTP %d 响应异常", r.HTTPStatus)
	}
}
