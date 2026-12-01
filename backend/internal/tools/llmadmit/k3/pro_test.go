package k3

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

func TestProV2VideoRequiresBothDistinctColors(t *testing.T) {
	for _, tc := range []struct {
		name     string
		answers  []string
		want     string
		warnings int
	}{
		{"exact", []string{"红色。", "蓝色"}, suite.StatusPassed, 0},
		{"production reply", []string{"从视频的00:00到00:04，每一帧的画面都显示出纯红色。\n因此，视频的主体颜色是红色。", "通过观察视频截图，从 00:00 到 00:04 的所有画面均呈现出纯蓝色，没有出现任何红色。因此，视频的主体颜色是蓝色，且该颜色从视频一开始就存在。\n\n在第 0 秒"}, suite.StatusPassed, 2},
		{"negated distractor", []string{"红色", "不是红色而是蓝色"}, suite.StatusPassed, 1},
		{"negated correct color", []string{"红色", "主体不是蓝色，而是红色。"}, suite.StatusFailed, 0},
		{"swapped long answers", []string{"主体是蓝色。", "视频的主体颜色是红色。"}, suite.StatusFailed, 0},
		{"another color", []string{"主体是绿色。", "蓝色"}, suite.StatusFailed, 0},
		{"ambiguous", []string{"红或蓝", "蓝色"}, suite.StatusSkipped, 0},
		{"alternate claim", []string{"红色", "主体颜色是蓝色，或者红色。"}, suite.StatusSkipped, 0},
		{"explicit uncertainty", []string{"无法判断，主体是红色。", "蓝色"}, suite.StatusSkipped, 0},
		{"contradictory", []string{"主体是红色。主体是蓝色。", "蓝色"}, suite.StatusSkipped, 0},
		{"only excludes other color", []string{"红色", "没有出现任何红色。"}, suite.StatusSkipped, 0},
		{"unavailable", []string{"", "蓝色"}, suite.StatusSkipped, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			next := 0
			c := &suite.CaseCtx{Context: context.Background(), CompareChat: func(body map[string]any) suite.CallResult {
				message := body["messages"].([]any)[0].(map[string]any)
				if body["max_completion_tokens"] != 4096 || !strings.Contains(fmt.Sprint(message["content"]), "data:video/mp4;base64,") {
					t.Fatal("expected inline MP4 and modern budget")
				}
				answer := tc.answers[next]
				next++
				if answer == "" {
					return suite.CallResult{HTTPStatus: 429}
				}
				return proTestReply(answer, "stop", "")
			}}
			if got := proInlineVideoV2(c); got.Status != tc.want || len(got.Evidence) != 2 {
				t.Fatalf("%+v: %v", tc, got.Status)
			} else if got.Status == suite.StatusPassed && len(got.Defects) != tc.warnings {
				t.Fatalf("unexpected format warnings: %+v", got.Defects)
			} else if got.Status == suite.StatusSkipped && got.Metrics["assessment"] != "inconclusive" {
				t.Fatalf("missing inconclusive assessment: %+v", got)
			}
		})
	}
}

func TestProVideoWireRequestMatchesEvidence(t *testing.T) {
	requests := make(chan map[string]any, 2)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		answer := "红色"
		if len(requests) == 1 {
			answer = "主体为蓝色，没有红色。"
		}
		requests <- body
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprintf(w, `{"object":"chat.completion","choices":[{"message":{"content":%q,"reasoning_content":"在第 0 秒"},"finish_reason":"stop"}]}`, answer)
	}))
	defer server.Close()
	c := &suite.CaseCtx{Context: context.Background(), Client: suite.NewClient(),
		Target: suite.Target{BaseURL: server.URL, Model: ProModel}}
	out := proInlineVideoV2(c)
	if out.Status != suite.StatusPassed || len(requests) != 2 || len(out.Evidence) != 2 {
		t.Fatalf("unexpected response: %s, requests=%d, evidence=%d", out.Status, len(requests), len(out.Evidence))
	}
	for i, clip := range [][]byte{redMP4, blueMP4} {
		wire := <-requests
		want := map[string]any{"model": ProModel, "reasoning_effort": "low", "max_completion_tokens": float64(4096),
			"messages": videoMsg("这段视频主体是红色还是蓝色？只回答一种颜色。", videoDataURI(clip))}
		if !reflect.DeepEqual(wire, want) {
			t.Fatalf("request %d changed", i+1)
		}
		var exported map[string]any
		if err := json.Unmarshal([]byte(out.Evidence[i].Request), &exported); err != nil || !reflect.DeepEqual(exported, truncateMedia(wire)) {
			t.Fatalf("request %d evidence differs from wire body beyond media abbreviation: %v", i+1, err)
		}
	}
}

func proTestReply(content, finish, usage string) suite.CallResult {
	return suite.CallResult{HTTPStatus: 200, Content: content, FinishReason: finish, Raw: fmt.Sprintf(`{"object":"chat.completion","choices":[{"message":{"content":%q},"finish_reason":%q}]%s}`, content, finish, usage)}
}

func TestProV2StopAndCacheObservations(t *testing.T) {
	c := &suite.CaseCtx{Context: context.Background()}
	c.CompareChat = func(map[string]any) suite.CallResult { return suite.CallResult{HTTPStatus: 429} }
	if out := proEOSV2(c); out.Status != suite.StatusSkipped || len(out.Evidence) != 20 {
		t.Fatal("429 must be inconclusive")
	}
	c.CompareChat = func(map[string]any) suite.CallResult { return proTestReply("", "stop", "") }
	if out := proEOSV2(c); out.Status != suite.StatusFailed {
		t.Fatal("successful stop with empty content must fail")
	}
	for _, tc := range []struct{ usage, want string }{
		{`,"usage":{"prompt_tokens":2048,"completion_tokens":2,"total_tokens":2050,"prompt_tokens_details":{"cached_tokens":0,"cache_write_tokens":0}}`, suite.StatusPassed},
		{`,"usage":{"prompt_tokens":2048,"completion_tokens":2,"total_tokens":2050,"prompt_tokens_details":{"cached_tokens":4096}}`, suite.StatusFailed},
		{`,"usage":{"prompt_tokens":2048,"completion_tokens":2,"total_tokens":2050}`, suite.StatusSkipped},
	} {
		n := 0
		c.CompareChat = func(map[string]any) suite.CallResult {
			n++
			if n <= 2 {
				return suite.CallResult{HTTPStatus: 200, Usage: &suite.Usage{PromptTokens: 50 + 500*(n-1)}}
			}
			return proTestReply("OK", "stop", tc.usage)
		}
		if out := proCacheV2(c); out.Status != tc.want {
			t.Fatalf("cache classification for %s: %s", tc.usage, out.Status)
		}
	}
}

func TestProJSONRequiresExactStrictFields(t *testing.T) {
	for _, tc := range []struct{ body, status string }{
		{`{"name":"北京","temp":26}`, suite.StatusPassed},
		{`{"name":"北京","temp":null}`, suite.StatusFailed},
		{`{"name":"上海","temp":26}`, suite.StatusFailed},
		{`{"name":"北京","temp":26,"extra":1}`, suite.StatusFailed},
	} {
		ctx := &suite.CaseCtx{Context: context.Background(), CompareChat: func(body map[string]any) suite.CallResult {
			if body["max_completion_tokens"] != 1024 {
				t.Fatal("wrong budget")
			}
			return suite.CallResult{HTTPStatus: 200, Content: tc.body, Raw: `{"object":"chat.completion","choices":[{"message":{"content":"fixture"},"finish_reason":"stop"}]}`}
		}}
		if got := proJSON(ctx, true, false); got.Status != tc.status {
			t.Fatalf("%s -> %s", tc.body, got.Status)
		}
	}
}

func TestProStreamChecksRealTermination(t *testing.T) {
	r := suite.CallResult{HTTPStatus: 200, FinishReason: "stop", Raw: "data: {\"choices\":[{\"delta\":{\"content\":\"[DONE]\"}}]}\n"}
	if _, ok := proStreamUsage(r); ok {
		t.Fatal("content masqueraded as terminator")
	}
	r.Raw += "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":1,\"completion_tokens\":2,\"total_tokens\":3}}\n\ndata: [DONE]\n\n"
	u, ok := proStreamUsage(r)
	if !ok || !u.complete() {
		t.Fatal("valid single data message with usage was rejected")
	}
}

func TestProToolArgumentsAndContextMarkers(t *testing.T) {
	r := suite.CallResult{HTTPStatus: 200, FinishReason: "tool_calls", ToolCalls: []suite.ToolCall{{ID: "call", Name: "get_weather", Arguments: `{"city":"上海"}`}}}
	if proToolCall(r) {
		t.Fatal("wrong city passed")
	}
	r.ToolCalls[0].Arguments = `{"city":"北京"}`
	if !proToolCall(r) {
		t.Fatal("expected tool arguments failed")
	}
	p := proContextFixture(strings.Repeat("语料", 500), [3]string{"FIRST", "MIDDLE", "LAST"})
	if strings.Index(p, "FIRST") > 150 || strings.Index(p, "MIDDLE") < 450 || strings.Index(p, "LAST") < 950 {
		t.Fatal("markers not spread across text")
	}
}
