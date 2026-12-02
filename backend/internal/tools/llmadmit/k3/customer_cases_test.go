package k3

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

func TestCustomerJSONPartialMock(t *testing.T) {
	for _, missingDone := range []bool{false, true} {
		c := diagnosticContext(t, func(w http.ResponseWriter, r *http.Request) {
			var body struct {
				Stream   bool
				Messages []map[string]any
				Model    string
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil || body.Model != ProModel || len(body.Messages) != 2 ||
				body.Messages[1]["partial"] != true || body.Messages[1]["content"] != "{\"answer\":" {
				t.Error("partial request did not preserve the model and assistant prefix")
			}
			if body.Stream {
				w.Header().Set("Content-Type", "text/event-stream")
				io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"\\\"PAR\"}}]}\n\n"+
					"data: {\"choices\":[{\"delta\":{\"content\":\"IS\\\"}\"},\"finish_reason\":\"stop\"}]}\n\n")
				if !missingDone {
					io.WriteString(w, doneFrame)
				}
			} else {
				w.Header().Set("Content-Type", "application/json")
				io.WriteString(w, "{\"choices\":[{\"message\":{\"role\":\"assistant\",\"content\":\"\\\"PARIS\\\"}\"},\"finish_reason\":\"stop\"}]}")
			}
		})
		out := jsonPartial(c, true)
		want := suite.StatusPassed
		if missingDone {
			want = suite.StatusFailed
		}
		if out.Status != want || len(out.Evidence) != 2 {
			t.Fatalf("got %+v, want %s", out, want)
		}
	}
}

func TestCustomerNestedToolMock(t *testing.T) {
	for _, structuredRef := range []bool{true, false} {
		c := diagnosticContext(t, func(w http.ResponseWriter, r *http.Request) {
			raw, _ := io.ReadAll(r.Body)
			if strings.Contains(string(raw), "#/$defs/missing") {
				w.Header().Set("Content-Type", "application/json")
				if structuredRef {
					w.WriteHeader(422)
					io.WriteString(w, "{\"error\":{\"message\":\"invalid schema $ref\"}}")
					return
				}
				io.WriteString(w, "{\"choices\":[{\"message\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}")
				return
			}
			w.Header().Set("Content-Type", "text/event-stream")
			for _, p := range []string{
				"{\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"c1\",\"function\":{\"name\":\"lookup\",\"arguments\":\"{\\\"city\\\":{\"}}]}}]}",
				"{\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"\\\"name\\\":\\\"Paris\\\"}}\"}}]},\"finish_reason\":\"tool_calls\"}]}",
			} {
				io.WriteString(w, "data: "+p+"\n\n")
			}
			io.WriteString(w, doneFrame)
		})
		out := nestedToolSchema(c, true)
		want := suite.StatusPassed
		if !structuredRef {
			want = suite.StatusSkipped
		}
		if out.Status != want || len(out.Evidence) != 2 {
			t.Fatalf("got %+v, want %s", out, want)
		}
	}
}

func TestPreviouslySkippedResultsUseObservableContracts(t *testing.T) {
	text := suite.CallResult{HTTPStatus: 200, FinishReason: "stop", Content: "fixture"}
	bad := suite.CallResult{HTTPStatus: 422, Raw: "{\"error\":{\"message\":\"invalid messages\"}}"}
	for _, tc := range []struct {
		id, want string
		evidence []suite.Evidence
	}{
		{"F-08", "passed", []suite.Evidence{{Label: "合法固定采样参数", Result: text}}},
		{"F-09", "inconclusive", []suite.Evidence{{Label: "thinking.disabled", Result: text}, {Result: text}}},
		{"M-04", "failed", []suite.Evidence{{Label: "max_tokens=32", Result: suite.CallResult{HTTPStatus: 200, FinishReason: "stop", Usage: &suite.Usage{CompletionTokens: 592}}}}},
		{"M-04", "passed", []suite.Evidence{{Label: "max_tokens=32", Result: suite.CallResult{HTTPStatus: 200, FinishReason: "length", Usage: &suite.Usage{CompletionTokens: 32}}}}},
		{"M-04", "inconclusive", []suite.Evidence{{Label: "max_tokens=32", Result: text}}},
		{"M-15", "inconclusive", []suite.Evidence{{Result: suite.CallResult{HTTPStatus: 422, Raw: `{"error":{"param":"reasoning_effort","message":"medium is unsupported"}}`}}}},
		{"M-27", "inconclusive", []suite.Evidence{{Result: text}}},
		{"M-27", "passed", []suite.Evidence{{Result: suite.CallResult{HTTPStatus: 400, Raw: `{"error":{"message":"unknown function not_exist_fn"}}`}}}},
		{"M-27", "inconclusive", []suite.Evidence{{Result: suite.CallResult{HTTPStatus: 400, Raw: `{"error":{"message":"tool_choice 'specified' is incompatible with thinking enabled"}}`}}}},
		{"M-44", "passed", []suite.Evidence{{Label: "错误体", Result: suite.CallResult{HTTPStatus: 404, Raw: `{"error":{"message":"model not found"}}`}}}},
		{"M-44", "inconclusive", []suite.Evidence{{Label: "错误体", Result: suite.CallResult{HTTPStatus: 404, Raw: `<html>not found</html>`}}}},
		{"M-44", "failed", []suite.Evidence{{Label: "错误体", Result: suite.CallResult{HTTPStatus: 404, Raw: `{"error":{"message":"LiteLLM model not found"}}`}}}},
		{"M-19", "inconclusive", []suite.Evidence{{Result: text}}},
		{"M-19", "failed", []suite.Evidence{{Result: suite.CallResult{HTTPStatus: 200, FinishReason: "tool_calls", ToolCalls: []suite.ToolCall{{ID: "x", Name: "undeclared", Arguments: "{}"}}}}}},
		{"M-25", "passed", []suite.Evidence{{Label: "tool 回传 ERROR", Result: text}}},
		{"M-43", "passed", []suite.Evidence{{Label: "无效模型", Result: suite.CallResult{HTTPStatus: 404}}, {Label: "messages 缺失", Result: bad}, {Label: "messages 空数组", Result: bad}, {Label: "messages 错误类型", Result: bad}}},
		{"M-43", "failed", []suite.Evidence{{Label: "无效模型", Result: suite.CallResult{HTTPStatus: 404}}, {Label: "messages 缺失", Result: text}, {Label: "messages 空数组", Result: bad}, {Label: "messages 错误类型", Result: bad}}},
		{"M-53", "inconclusive", []suite.Evidence{{Result: text}}},
	} {
		if got, reason := RateCustomerEvidence(tc.id, tc.evidence); got != tc.want || reason == "" {
			t.Errorf("%s: %s %q, want %s", tc.id, got, reason, tc.want)
		}
	}
}

func TestCustomerCacheImmediateReplayByProtocol(t *testing.T) {
	for _, tc := range []struct{ id, path, warm, repeat string }{
		{"M-55", "/v1/chat/completions",
			"{\"prompt_tokens\":100,\"completion_tokens\":1,\"total_tokens\":101,\"prompt_tokens_details\":{\"cache_write_tokens\":80,\"cache_write_tokens_details\":{\"ttl_1h_tokens\":80}}}",
			"{\"prompt_tokens\":100,\"completion_tokens\":1,\"total_tokens\":101,\"prompt_tokens_details\":{\"cached_tokens\":80,\"cache_write_tokens\":0}}"},
		{"M-56", "/v1/responses",
			"{\"input_tokens\":100,\"output_tokens\":1,\"total_tokens\":101,\"input_tokens_details\":{\"cache_write_tokens\":80,\"cache_write_tokens_details\":{\"ttl_1h_tokens\":80}}}",
			"{\"input_tokens\":100,\"output_tokens\":1,\"total_tokens\":101,\"input_tokens_details\":{\"cached_tokens\":80,\"cache_write_tokens\":0}}"},
		{"M-57", "/v1/messages",
			"{\"input_tokens\":20,\"output_tokens\":1,\"cache_creation_input_tokens\":80,\"cache_creation\":{\"ephemeral_1h_input_tokens\":80}}",
			"{\"input_tokens\":20,\"output_tokens\":1,\"cache_read_input_tokens\":80,\"cache_creation_input_tokens\":0}"},
	} {
		t.Run(tc.id, func(t *testing.T) {
			var calls int
			var original string
			c := diagnosticContext(t, func(w http.ResponseWriter, r *http.Request) {
				calls++
				w.Header().Set("Content-Type", "application/json")
				if calls <= 2 {
					n := 10
					if calls == 2 {
						n = 510
					}
					fmt.Fprintf(w, "{\"choices\":[{\"message\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":%d}}", n)
					return
				}
				b, _ := io.ReadAll(r.Body)
				if r.URL.Path != tc.path {
					t.Errorf("wrong protocol path %s", r.URL.Path)
				}
				if calls == 3 {
					original = string(b)
					io.WriteString(w, "{\"usage\":"+tc.warm+"}")
					return
				}
				if string(b) != original {
					t.Error("replay changed the cache key request")
				}
				io.WriteString(w, "{\"usage\":"+tc.repeat+"}")
			})
			out := auditCache(c, tc.id, true)
			if out.Status != suite.StatusPassed || calls != 4 {
				t.Fatalf("status=%s calls=%d %s", out.Status, calls, out.Summary)
			}
		})
	}
}
