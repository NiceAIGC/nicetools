package k3

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

func TestProV2VideoRequiresBothDistinctColors(t *testing.T) {
	for _, tc := range []struct {
		answers []string
		want    string
	}{
		{[]string{"红色。", "蓝色"}, suite.StatusPassed},
		{[]string{"红或蓝", "蓝色"}, suite.StatusFailed},
		{[]string{"", "蓝色"}, suite.StatusSkipped},
	} {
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
