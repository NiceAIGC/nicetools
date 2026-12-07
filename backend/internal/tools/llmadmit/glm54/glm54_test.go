package glm54

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

func withServer(t *testing.T, h http.HandlerFunc, fn func(*suite.CaseCtx)) {
	t.Helper()
	s := httptest.NewServer(h)
	defer s.Close()
	fn(&suite.CaseCtx{Context: context.Background(), Target: suite.Target{BaseURL: s.URL, Model: "glm-5.4", APIKey: "fixture"}, Client: suite.NewClient()})
}
func reply(w http.ResponseWriter, req *http.Request, body string) {
	var got map[string]any
	if json.NewDecoder(req.Body).Decode(&got) != nil {
		http.Error(w, "bad json", 400)
		return
	}
	if got["model"] != "glm-5.4" {
		http.Error(w, "wrong model", 400)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(body))
}
func TestSuiteIdentityCountsAndDocs(t *testing.T) {
	s := Suite()
	if s.ID != "glm-5.4-v1" || s.Name != "智谱 GLM-5.4" || s.DefaultModel != "glm-5.4" {
		t.Fatalf("identity: %+v", s)
	}
	if len(s.Cases) != 83 {
		t.Fatalf("expected 83 cases, got %d", len(s.Cases))
	}
	ids := map[string]bool{}
	defaultCases := map[string]bool{}
	for _, c := range s.Cases {
		if ids[c.ID] {
			t.Fatalf("duplicate %s", c.ID)
		}
		ids[c.ID] = true
		defaultCases[c.ID] = !c.DefaultSkip
		if c.Capability != "" {
			t.Fatalf("unexpected capability exemption %s", c.ID)
		}
		if c.Doc.Method == "" || c.Doc.Expect == "" || !strings.HasPrefix(c.Doc.Ref, "https://") {
			t.Fatalf("incomplete doc %s: %+v", c.ID, c.Doc)
		}
	}
	for _, id := range []string{
		"G54-CHAT", "G54-SSE", "G54-JSON", "G54-STREAM-THINK", "G54-STREAM-CHUNK-USAGE", "G54-STREAM-ERROR-CONTENT-TYPE", "G54-MODEL-IDENTITY", "G54-SYSTEM", "G54-THINK-HIGH", "G54-TOOLS", "G54-TOOL-STREAM", "G54-AGENT",
		"GLM-I-BASE64", "GLM-V-ORDER", "G54-CACHE", "G54-STABILITY",
		"G54-STUDIO-MESSAGES-MISSING", "G54-STUDIO-MESSAGES-OBJECT",
		"G54-STUDIO-TOOLS-MISSING_FUNCTION", "G54-STUDIO-MAX_TOKENS-ONE",
	} {
		if !defaultCases[id] {
			t.Errorf("%s must be selected by default", id)
		}
	}
	for _, id := range []string{
		"G54-CONTEXT-1M", "G54-LONG-OUTPUT", "G54-LOAD", "G54-STUDIO-MAX_TOKENS-OVER",
		"G54-STUDIO-REQUEST_ID-LENGTH_64", "G54-STUDIO-MESSAGES-EMPTY",
		"G54-STUDIO-THINKING-CLEAR_TYPE", "G54-STUDIO-TOOL_CHOICE-NAMED",
	} {
		if !ids[id] || defaultCases[id] {
			t.Errorf("%s must be available for manual selection only", id)
		}
	}
}
func TestChatPositiveAndBusinessError(t *testing.T) {
	body := `{"choices":[{"message":{"content":"GLM54_OK"},"finish_reason":"stop"}],"usage":{"prompt_tokens":8,"completion_tokens":2,"total_tokens":10}}`
	withServer(t, func(w http.ResponseWriter, r *http.Request) { reply(w, r, body) }, func(c *suite.CaseCtx) {
		if o := simple(c); o.Status != suite.StatusPassed {
			t.Fatalf("positive: %+v", o)
		}
	})
	business := `{"error":{"code":1210,"message":"thinking disabled"}}`
	withServer(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(200); _, _ = w.Write([]byte(business)) }, func(c *suite.CaseCtx) {
		if o := simple(c); o.Status == suite.StatusPassed {
			t.Fatalf("HTTP200 business error passed: %+v", o)
		}
	})
}
func TestSSEAuditPositiveAndNegative(t *testing.T) {
	good := "data: {\"choices\":[{\"delta\":{\"content\":\"GLM54_OK\"}}]}\n\n" +
		"data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n" +
		"data: {\"choices\":[],\"usage\":{\"prompt_tokens\":8,\"completion_tokens\":2,\"total_tokens\":10}}\n\n" +
		"data: [DONE]\n\n"
	withServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = fmt.Fprint(w, good)
	}, func(c *suite.CaseCtx) {
		o := stream(c)
		if o.Status != suite.StatusPassed {
			t.Fatalf("SSE positive: %+v", o)
		}
	})
	bad := "data: {\"error\":{\"message\":\"backend failed\"}}\n\n" + "data: [DONE]\n\n"
	withServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = fmt.Fprint(w, bad)
	}, func(c *suite.CaseCtx) {
		o := stream(c)
		if o.Status == suite.StatusPassed {
			t.Fatalf("SSE error passed: %+v", o)
		}
	})
}
func TestThinkingDisabledOnlyRelated400Passes(t *testing.T) {
	for _, tc := range []struct {
		status int
		body   string
		pass   bool
	}{{400, `{"error":{"code":1210,"message":"thinking disabled"}}`, true}, {422, `{"error":{"message":"invalid thinking type disabled"}}`, true}, {401, `{"error":{"message":"thinking disabled unauthorized"}}`, false}, {429, `{"error":{"message":"thinking disabled rate limit"}}`, false}, {400, `{"error":{"message":"unknown model"}}`, false}} {
		withServer(t, func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(tc.status)
			_, _ = w.Write([]byte(tc.body))
		}, func(c *suite.CaseCtx) {
			o := disabled(c)
			if (o.Status == suite.StatusPassed) != tc.pass {
				t.Fatalf("status=%d body=%s got=%+v", tc.status, tc.body, o)
			}
		})
	}
}
func TestToolLoopDeterministicNoModelCodeExecution(t *testing.T) {
	body := `{"choices":[{"message":{"content":"","reasoning_content":"plan","tool_calls":[{"id":"call1","type":"function","function":{"name":"add","arguments":"{\"a\":19,\"b\":23}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":8,"completion_tokens":3,"total_tokens":11}}`
	final := `{"choices":[{"message":{"content":"42"},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":1,"total_tokens":13}}`
	n := 0
	withServer(t, func(w http.ResponseWriter, r *http.Request) {
		n++
		if n == 1 {
			reply(w, r, body)
		} else {
			reply(w, r, final)
		}
	}, func(c *suite.CaseCtx) {
		o := toolLoop(c, false, false, false)
		if o.Status != suite.StatusPassed {
			t.Fatalf("tool loop: %+v", o)
		}
	})
}
func TestToolLoopRejectsInvalidToolArguments(t *testing.T) {
	body := `{"choices":[{"message":{"reasoning_content":"plan","tool_calls":[{"id":"call1","function":{"name":"add","arguments":"{\\\"a\\\":19}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":8,"completion_tokens":3,"total_tokens":11}}`
	withServer(t, func(w http.ResponseWriter, r *http.Request) { reply(w, r, body) }, func(c *suite.CaseCtx) {
		o := toolLoop(c, false, false, false)
		if o.Status == suite.StatusPassed {
			t.Fatalf("malformed params passed: %+v", o)
		}
	})
}
func TestMediaFixtures(t *testing.T) {
	for _, name := range []string{"glm54-grid.png", "glm54-asset-a.png", "glm54-asset-b.png"} {
		b, m, ok := Media(name)
		if !ok || m != "image/png" || !strings.HasPrefix(string(b), "\x89PNG\r\n\x1a\n") {
			t.Fatalf("bad png fixture %s", name)
		}
	}
	b, m, ok := Media("glm54-fixture.pdf")
	if !ok || m != "application/pdf" || !strings.HasPrefix(string(b), "%PDF-1.4") || !strings.Contains(string(b), "startxref") {
		t.Fatal("bad PDF fixture")
	}
	if _, _, ok := Media("missing"); ok {
		t.Fatal("unknown media present")
	}
}
