package k3

import (
	"context"
	"reflect"
	"strings"
	"testing"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

func TestProV21OnlyChangesCalibratedCases(t *testing.T) {
	before, current := ProV2Suite(), ProV21Suite()
	if before.ID == current.ID || !IsProSuite(current.ID) || len(before.Cases) != len(current.Cases) {
		t.Fatal("versions must coexist with the same case catalog")
	}
	changed := map[string]bool{"M-12": true, "M-15": true, "M-18": true, "F-08": true}
	for i, now := range current.Cases {
		old := before.Cases[i]
		if old.ID != now.ID || old.Level != now.Level || old.DefaultSkip != now.DefaultSkip {
			t.Fatalf("unexpected case metadata change: %s", old.ID)
		}
		if got := old.Doc != now.Doc; got != changed[old.ID] {
			t.Fatalf("unexpected rule change: %s", old.ID)
		}
		if got := reflect.ValueOf(old.Run).Pointer() != reflect.ValueOf(now.Run).Pointer(); got != changed[old.ID] {
			t.Fatalf("unexpected executor change: %s", old.ID)
		}
	}
}

func TestProV21EffortSignalsAndTruncation(t *testing.T) {
	noSignals := proTestReply("", "stop", "")
	truncated := proTestReply("", "length", "")
	textOnly := proTestReply("任意回答", "stop", "")
	textOnly.Reasoning = "可观测"
	usageOnly := proTestReply("", "length", "")
	usageOnly.Usage = &suite.Usage{ReasoningTokens: 1}
	for _, tc := range []struct {
		name         string
		last         suite.CallResult
		want, detail string
	}{
		{"either signal suffices", textOnly, suite.StatusPassed, "仅有推理用量"},
		{"missing on complete response", noSignals, suite.StatusFailed, "缺少推理正文和用量"},
		{"truncated without signals", truncated, suite.StatusSkipped, "输出截断，推理证据不足"},
		{"429 is not truncation", suite.CallResult{HTTPStatus: 429, FinishReason: "length"}, suite.StatusFailed, "HTTP 429"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			run := func(fn func(*suite.CaseCtx) suite.Outcome) suite.Outcome {
				responses := []suite.CallResult{textOnly, usageOnly, tc.last}
				i := 0
				result := fn(&suite.CaseCtx{Context: context.Background(), CompareChat: func(body map[string]any) suite.CallResult {
					if body["max_completion_tokens"] != 1024 || body["reasoning_effort"] != []string{"low", "high", "max"}[i] {
						t.Fatalf("unexpected request: %v", body)
					}
					r := responses[i]
					i++
					return r
				}})
				if i != 3 {
					t.Fatal("expected exactly three effort probes")
				}
				return result
			}
			if got := run(proEffortV21); got.Status != tc.want || !strings.Contains(got.Summary, tc.detail) {
				t.Fatalf("got %+v", got)
			}
			if tc.want == suite.StatusSkipped && run(proEffortV2).Status != suite.StatusFailed {
				t.Fatal("existing v2 verdict changed")
			}
		})
	}
}

func TestProV21TextAndObservationDiagnoses(t *testing.T) {
	atLimit := proTestReply("", "length", "")
	content := proTestReply("你好，今天见到你真好。", "stop", "")
	malformed := suite.CallResult{HTTPStatus: 200, FinishReason: "length", Raw: `{"object":"chat.completion","choices":[{"finish_reason":"length"}]}`}
	for _, tc := range []struct {
		name           string
		run            func(*suite.CaseCtx) suite.Outcome
		response       suite.CallResult
		status, detail string
	}{
		{"valid text", proPlainTextV21, content, suite.StatusPassed, "有效 Chat"},
		{"text at length with no body", proPlainTextV21, atLimit, suite.StatusSkipped, "待复核"},
		{"malformed is not a valid truncation", proPlainTextV21, malformed, suite.StatusFailed, "未满足"},
		{"old text rule preserved", proPlainText, atLimit, suite.StatusFailed, "未满足"},
		{"medium accepted but truncated", proEffortInvalidV21, atLimit, suite.StatusSkipped, "实际档位是否生效待验证"},
		{"medium rejected", proEffortInvalidV21, suite.CallResult{HTTPStatus: 400}, suite.StatusSkipped, "请求被拒"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := tc.run(&suite.CaseCtx{Context: context.Background(), CompareChat: func(map[string]any) suite.CallResult { return tc.response }})
			if got.Status != tc.status || !strings.Contains(got.Summary, tc.detail) {
				t.Fatalf("got %+v", got)
			}
		})
	}
	responses := []suite.CallResult{{ErrKind: "transport"}, {HTTPStatus: 400}, {HTTPStatus: 429}, content}
	i := 0
	got := proSamplingV21(&suite.CaseCtx{Context: context.Background(), CompareChat: func(map[string]any) suite.CallResult {
		r := responses[i]
		i++
		return r
	}})
	if i != 4 || got.Status != suite.StatusSkipped || len(got.Evidence) != 4 ||
		!strings.Contains(got.Summary, "传输失败或超时") || !strings.Contains(got.Summary, "400 请求被拒") ||
		!strings.Contains(got.Summary, "429 限流") || !strings.Contains(got.Summary, "200 接受") {
		t.Fatalf("unexpected F-08 observation: %+v", got)
	}
}
