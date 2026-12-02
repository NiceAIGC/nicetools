package k3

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

// M-30B / M-B2：URL 通道因未配置公开媒体地址而没有发出请求时，整项不得记为通过。
func TestVideoURLChannelUntestedIsNotPassed(t *testing.T) {
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"object":"chat.completion","choices":[{"message":{"role":"assistant","content":"红色"},"finish_reason":"stop"}],"usage":{"prompt_tokens":9,"completion_tokens":2,"total_tokens":11}}`)
	}))
	defer server.Close()
	c := &suite.CaseCtx{Context: context.Background(), Client: suite.NewClient(), Target: suite.Target{BaseURL: server.URL, Model: ProModel}}
	c.MediaURL = func(string) string { return "" }

	out := m30BVideoChannels(c)
	if out.Status != suite.StatusSkipped || out.Metrics["assessment"] != "inconclusive" || !strings.Contains(out.Summary, "URL 通道未执行") || !strings.Contains(out.Summary, "PUBLIC_ORIGIN") || len(out.Evidence) != 1 {
		t.Fatalf("untested URL channel must not pass the whole case: %+v", out)
	}
	before := requests
	out = mB2VideoLimit(c)
	if out.Status != suite.StatusSkipped || out.Metrics["assessment"] != "inconclusive" || !strings.Contains(out.Summary, "URL 通道未执行") || requests <= before {
		t.Fatalf("untested URL channel must not pass the video limit case: %+v", out)
	}

	// 配置了公开媒体地址后，两条通道都真实发出请求，整项才可记为通过。
	c.MediaURL = func(name string) string { return "https://media.example.test/" + name }
	out = m30BVideoChannels(c)
	if out.Status != suite.StatusPassed || len(out.Evidence) != 2 || out.Metrics["url_supported"] != true {
		t.Fatalf("both channels must run once a media URL is configured: %+v", out)
	}
	out = mB2VideoLimit(c)
	if out.Status != suite.StatusPassed || out.Metrics["url_supported"] != true {
		t.Fatalf("video limit URL search must run once a media URL is configured: %+v", out)
	}
}

// 网关明确拒绝 http(s) URL（HTTP 400）属于已执行后的记录，不影响 base64 通道的结论。
func TestVideoURLChannelRejectedIsRecorded(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []struct {
				Content []struct {
					VideoURL struct{ URL string } `json:"video_url"`
				} `json:"content"`
			} `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		if len(body.Messages) > 0 && len(body.Messages[0].Content) > 0 && strings.HasPrefix(body.Messages[0].Content[0].VideoURL.URL, "http") {
			w.WriteHeader(http.StatusBadRequest)
			fmt.Fprint(w, `{"error":{"message":"unsupported video url"}}`)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"object":"chat.completion","choices":[{"message":{"role":"assistant","content":"红色"},"finish_reason":"stop"}]}`)
	}))
	defer server.Close()
	c := &suite.CaseCtx{Context: context.Background(), Client: suite.NewClient(), Target: suite.Target{BaseURL: server.URL, Model: ProModel},
		MediaURL: func(name string) string { return "https://media.example.test/" + name }}
	out := m30BVideoChannels(c)
	if out.Status != suite.StatusPassed || len(out.Evidence) != 2 || out.Metrics["url_supported"] != false {
		t.Fatalf("rejected URL channel is executed and recorded: %+v", out)
	}
}
