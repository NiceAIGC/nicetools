package k3

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

func diagnosticContext(t *testing.T, handle http.HandlerFunc) *suite.CaseCtx {
	t.Helper()
	server := httptest.NewServer(handle)
	t.Cleanup(server.Close)
	return &suite.CaseCtx{Context: context.Background(), Client: suite.NewNoRedirectClient(), Target: suite.Target{BaseURL: server.URL + "/v1", Model: ProModel}}
}

const contentFrame = "data: {\"choices\":[{\"delta\":{\"content\":\"好\"}}]}\n\n"
const finishFrame = "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n"
const usageFrame = "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":20,\"completion_tokens\":1,\"total_tokens\":21}}\n\n"
const doneFrame = "data: [DONE]\n\n"

func TestDiagnosticStreamAudit(t *testing.T) {
	combined := "data: {\"choices\":[{\"delta\":{\"content\":\"好\"},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":20,\"completion_tokens\":1,\"total_tokens\":21}}\n\n"
	cases := []struct {
		name, stream, finding string
		usage                 bool
		status                string
	}{
		{"single choice and separate usage", "data: {\"choices\":[\n" + "data: {\"delta\":{\"content\":\"好\"},\"finish_reason\":\"stop\"}]}\n\n" + usageFrame + doneFrame, "", true, suite.StatusPassed},
		{"combined final usage", combined + ": heartbeat\n\n" + doneFrame, "", true, suite.StatusPassed},
		{"no terminal", contentFrame + finishFrame, "缺少 finish_reason 或 DONE", false, suite.StatusFailed},
		{"bad json", contentFrame + "data: oops\n\n" + finishFrame + doneFrame, "无效 SSE JSON 帧", false, suite.StatusFailed},
		{"stream error", contentFrame + "data: {\"error\":{\"message\":\"busy\"}}\n\n" + finishFrame + doneFrame, "流内错误", false, suite.StatusFailed},
		{"post finish", contentFrame + finishFrame + contentFrame + doneFrame, "结束帧后", false, suite.StatusFailed},
		{"post done", contentFrame + finishFrame + doneFrame + contentFrame, "DONE 后", false, suite.StatusFailed},
		{"premature usage", contentFrame + usageFrame + finishFrame + doneFrame, "缺少有效的终态 usage", true, suite.StatusFailed},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			c := diagnosticContext(t, func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				w.Header().Set("Content-Type", "text/event-stream")
				io.WriteString(w, tc.stream)
			})
			out := auditStream(c, true, tc.usage)
			if out.Status != tc.status || !strings.Contains(out.Summary, tc.finding) || calls.Load() != 1 {
				t.Fatalf("status=%s summary=%q calls=%d", out.Status, out.Summary, calls.Load())
			}
		})
	}
	t.Run("keepalive after done", func(t *testing.T) {
		c := diagnosticContext(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			io.WriteString(w, contentFrame+finishFrame+doneFrame)
			w.(http.Flusher).Flush()
			<-r.Context().Done()
		})
		out := auditStream(c, false, false)
		if out.Status != suite.StatusPassed || !strings.Contains(out.Summary, "尾部证据不足") {
			t.Fatal(out.Summary)
		}
	})
}

func TestDiagnosticMalformedRequestVariants(t *testing.T) {
	var calls atomic.Int32
	c := diagnosticContext(t, func(w http.ResponseWriter, r *http.Request) {
		var body map[string]json.RawMessage
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
			w.WriteHeader(500)
			return
		}
		switch calls.Add(1) {
		case 1:
			if _, exists := body["messages"]; exists {
				t.Error("messages should be absent")
			}
			w.WriteHeader(400)
			io.WriteString(w, `{"error":{"message":"messages required"}}`)
		case 2:
			if string(body["messages"]) != "[]" {
				t.Error("messages should be an empty array")
			}
			w.WriteHeader(429)
			io.WriteString(w, "<html>rate limiting</html>")
		case 3:
			if string(body["messages"]) != `"not-an-array"` {
				t.Error("messages should be a string")
			}
			w.WriteHeader(503)
			io.WriteString(w, `{"error":{"message":"upstream unavailable"}}`)
		}
	})
	out := withMalformedMessages(func(*suite.CaseCtx) suite.Outcome {
		return suite.Outcome{Status: suite.StatusSkipped, Summary: "原观察"}
	}, true)(c)
	if calls.Load() != 3 || out.Status != suite.StatusSkipped || len(out.Evidence) != 3 {
		t.Fatalf("unexpected result: %s / %d", out.Summary, calls.Load())
	}
	for _, want := range []string{"400 拒绝 · 结构化错误", "429 限流 · 非 JSON 错误页", "503 服务错误 · 结构化错误"} {
		if !strings.Contains(out.Summary, want) {
			t.Error(out.Summary)
		}
	}
}

func TestDiagnosticToolIDKeepsPositiveVerdict(t *testing.T) {
	var calls atomic.Int32
	c := diagnosticContext(t, func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Messages []map[string]any
			Stream   bool
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
			w.WriteHeader(500)
			return
		}
		n := calls.Add(1)
		if n <= 4 && n%2 == 1 {
			if req.Stream {
				io.WriteString(w, `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_real","function":{"name":"get_weather","arguments":"{\"city\":\"北京\"}"}}]},"finish_reason":"tool_calls"}]}`+"\n\n"+doneFrame)
				return
			}
			io.WriteString(w, `{"object":"chat.completion","choices":[{"message":{"role":"assistant","content":null,"tool_calls":[{"id":"call_real","type":"function","function":{"name":"get_weather","arguments":"{\"city\":\"北京\"}"}}]},"finish_reason":"tool_calls"}]}`)
			return
		}
		tool := req.Messages[len(req.Messages)-1]
		switch n {
		case 5:
			if id, _ := tool["tool_call_id"].(string); id == "" || id == "call_real" {
				t.Error("expected mismatched tool ID")
			}
			w.WriteHeader(400)
			io.WriteString(w, `{"error":{"message":"ID mismatch"}}`)
			return
		case 6:
			if _, exists := tool["tool_call_id"]; exists {
				t.Error("expected missing tool ID")
			}
		default:
			if tool["tool_call_id"] != "call_real" {
				t.Error("positive should retain ID")
			}
		}
		msg, _ := tool["content"].(string)
		code := msg[strings.LastIndex(msg, "：")+len("："):]
		if req.Stream {
			fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":%q},\"finish_reason\":\"stop\"}]}\n\n%s", code, doneFrame)
			return
		}
		fmt.Fprintf(w, `{"object":"chat.completion","choices":[{"message":{"role":"assistant","content":%q},"finish_reason":"stop"}]}`, code)
	})
	out := withWrongToolID(proToolLoop)(c)
	if calls.Load() != 6 || out.Status != suite.StatusPassed || len(out.Evidence) != 6 || !strings.Contains(out.Summary, "HTTP 200 未显示拒绝") {
		t.Fatalf("status=%s summary=%q calls=%d", out.Status, out.Summary, calls.Load())
	}
}

func TestDiagnosticCachePresenceAndConflicts(t *testing.T) {
	for _, tc := range []struct {
		name, caseID, body string
		header             map[string]string
		missing, conflict  bool
	}{
		{"missing", "M-39", `{"usage":{"prompt_tokens":100}}`, nil, true, false},
		{"zero", "M-39", `{"usage":{"prompt_tokens":100,"prompt_tokens_details":{"cached_tokens":0,"cache_write_tokens":0}}}`, nil, false, false},
		{"input overcount", "M-39", `{"usage":{"prompt_tokens":100,"prompt_tokens_details":{"cached_tokens":60,"cache_write_tokens":41}}}`, nil, false, true},
		{"headers disagree", "M-56", `{"usage":{"input_tokens":100,"input_tokens_details":{"cached_tokens":0,"cache_write_tokens":60,"cache_write_tokens_details":{"ttl_1h_tokens":50}}}}`, map[string]string{"msh-usage-cache-write-tokens-1h": "55"}, false, true},
		{"messages uncached input", "M-57", `{"usage":{"input_tokens":2,"cache_read_input_tokens":20,"cache_creation_input_tokens":60,"cache_creation":{"ephemeral_1h_input_tokens":60}}}`, nil, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := inspectCache(suite.CallResult{Raw: tc.body, ResponseHeaders: tc.header}, tc.caseID)
			if (got.Read == nil) != tc.missing || (len(got.Conflicts) > 0) != tc.conflict {
				t.Fatalf("%+v", got)
			}
		})
	}
}

func TestDiagnosticVideoOrderPreservesColorVerdict(t *testing.T) {
	var calls atomic.Int32
	c := diagnosticContext(t, func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Messages []struct {
				Content []struct {
					VideoURL struct{ URL string } `json:"video_url"`
				}
			}
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
			w.WriteHeader(500)
			return
		}
		n := calls.Add(1)
		expected := []byte(nil)
		text := "绿色、蓝色、红色。"
		switch n {
		case 1:
			expected = redBlueGreenMP4
			text = "red,blue,green"
		case 2:
			expected = greenBlueRedMP4
			text = "红、蓝、绿"
		}
		if len(req.Messages) == 0 || len(req.Messages[0].Content) < 2 || req.Messages[0].Content[0].VideoURL.URL != videoDataURI(expected) {
			t.Error("unexpected embedded media")
		}
		fmt.Fprintf(w, `{"object":"chat.completion","choices":[{"message":{"role":"assistant","content":%q},"finish_reason":"stop"}]}`, text)
	})
	run := withVideoOrder(func(*suite.CaseCtx) suite.Outcome { return pass("颜色正确", nil) }, true)
	// 能力豁免由执行器负责；到达用例的请求不再因 Declared 为空而额外豁免。
	if out := run(c); out.Status != suite.StatusPassed || calls.Load() != 2 {
		t.Fatalf("video order probes must run without a separate declaration check: %s %d", out.Status, calls.Load())
	}
	c.Declared = func(capability string) bool { return capability == CapVideo }
	calls.Store(0)
	out := run(c)
	if calls.Load() != 2 || out.Status != suite.StatusPassed || !strings.Contains(out.Summary, "时间顺序正确") || !strings.Contains(out.Summary, "顺序不同，待校准") {
		t.Fatal(out.Summary)
	}
}

func TestDiagnosticStandardsKeepSameCaseIDs(t *testing.T) {
	for _, pair := range [][2]suite.Suite{{Suite(), K3V2Suite()}, {ProV21Suite(), ProV22Suite()}} {
		if pair[0].ID == pair[1].ID || len(pair[1].Cases) != len(pair[0].Cases)+2 {
			t.Fatal("version identity or case count changed")
		}
		for _, added := range pair[1].Cases[len(pair[0].Cases):] {
			if !added.DefaultSkip {
				t.Fatalf("new customer case must be opt-in: %s", added.ID)
			}
		}
		for i, c := range pair[0].Cases {
			next := pair[1].Cases[i]
			if c.ID != next.ID || c.Level != next.Level || c.Capability != next.Capability {
				t.Fatalf("case policy changed for %s", c.ID)
			}
		}
	}
}

func TestDiagnosticCacheSamePrefixSequence(t *testing.T) {
	for _, tc := range []struct{ name, warm, replay, status string }{
		{"written and hit", `"cache_write_tokens":80`, `"cached_tokens":80`, suite.StatusPassed},
		{"written and explicitly missed", `"cache_write_tokens":80`, `"cached_tokens":0`, suite.StatusFailed},
		{"written but read field absent", `"cache_write_tokens":80`, "", suite.StatusSkipped},
		{"missing or zero", `"cache_write_tokens":0`, `"cached_tokens":0`, suite.StatusSkipped},
		{"contradictory", `"cache_write_tokens":101`, `"cached_tokens":80`, suite.StatusSkipped},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			var first string
			c := diagnosticContext(t, func(w http.ResponseWriter, r *http.Request) {
				raw, err := io.ReadAll(r.Body)
				if err != nil {
					t.Error(err)
					w.WriteHeader(500)
					return
				}
				n := calls.Add(1)
				input := 10
				details := ""
				switch n {
				case 2:
					input = 510
				case 3:
					input = 100
					first = string(raw)
					details = tc.warm
				case 4:
					input = 100
					details = tc.replay
					if string(raw) != first {
						t.Error("cache replay changed request")
					}
				}
				fmt.Fprintf(w, `{"object":"chat.completion","choices":[{"message":{"role":"assistant","content":"你好"},"finish_reason":"stop"}],"usage":{"prompt_tokens":%d,"completion_tokens":1,"total_tokens":%d,"prompt_tokens_details":{%s}}}`, input, input+1, details)
			})
			out := auditCache(c, "M-39", true)
			if out.Status != tc.status || calls.Load() != 4 || len(out.Evidence) != 2 {
				t.Fatalf("status=%s calls=%d summary=%s", out.Status, calls.Load(), out.Summary)
			}
		})
	}
}

func TestCacheScenariosKeepActualWireEvidence(t *testing.T) {
	for _, tc := range []struct{ field, status string }{
		{`"cached_tokens":80`, suite.StatusPassed},
		{`"cached_tokens":0`, suite.StatusFailed},
		{"", suite.StatusSkipped},
	} {
		t.Run(tc.status, func(t *testing.T) {
			var calls atomic.Int32
			c := diagnosticContext(t, func(w http.ResponseWriter, r *http.Request) {
				input := 100
				switch calls.Add(1) {
				case 1:
					input = 10
				case 2:
					input = 510
				}
				fmt.Fprintf(w, `{"choices":[{"message":{"role":"assistant","content":"OK"},"finish_reason":"stop"}],"usage":{"prompt_tokens":%d,"completion_tokens":1,"total_tokens":%d,"prompt_tokens_details":{%s}}}`, input, input+1, tc.field)
			})
			out := mB4CacheScenarios(c)
			if out.Status != tc.status || calls.Load() != 14 || len(out.Evidence) != 12 {
				t.Fatalf("status=%s calls=%d evidence=%d summary=%s", out.Status, calls.Load(), len(out.Evidence), out.Summary)
			}
			for _, item := range out.Evidence {
				if fmt.Sprintf("%x", sha256.Sum256([]byte(item.Request))) != item.Result.RequestSHA {
					t.Errorf("%s evidence does not match the HTTP body", item.Label)
				}
			}
		})
	}
}

func TestProToolErrorRecoveryReplaysAssistantMessage(t *testing.T) {
	for _, tc := range []struct{ content, finish, status string }{
		{"天气服务暂时不可用", "stop", suite.StatusPassed},
		{"", "stop", suite.StatusFailed},
		{"", "length", suite.StatusSkipped},
	} {
		t.Run(tc.status, func(t *testing.T) {
			var calls atomic.Int32
			c := diagnosticContext(t, func(w http.ResponseWriter, r *http.Request) {
				if calls.Add(1) == 1 {
					fmt.Fprint(w, `{"object":"chat.completion","choices":[{"message":{"role":"assistant","content":null,"reasoning_content":"回传此推理","tool_calls":[{"id":"call_from_provider","type":"function","function":{"name":"get_weather","arguments":"{\"city\":\"北京\"}"}}]},"finish_reason":"tool_calls"}]}`)
					return
				}
				var body struct {
					Messages []map[string]any `json:"messages"`
				}
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body.Messages) != 3 ||
					body.Messages[1]["reasoning_content"] != "回传此推理" ||
					body.Messages[2]["tool_call_id"] != "call_from_provider" ||
					body.Messages[2]["content"] != "ERROR: 服务暂时不可用" {
					t.Error("second request lost the real assistant message or matching tool error")
				}
				fmt.Fprintf(w, `{"object":"chat.completion","choices":[{"message":{"role":"assistant","content":%q},"finish_reason":%q}]}`, tc.content, tc.finish)
			})
			out := applyCustomerRating(proToolErrorRecovery(c), "M-25")
			if out.Status != tc.status || len(out.Evidence) != 2 {
				t.Fatalf("status=%s evidence=%d summary=%s", out.Status, len(out.Evidence), out.Summary)
			}
		})
	}
}
