package llmadmit

import (
	"bytes"
	"encoding/json"
	"github.com/gin-gonic/gin"
	"net/http"
	"net/http/httptest"
	"nicetools/backend/internal/tools/llmadmit/suite"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestGLM54CreateExecuteAndReportWithNativeV4(t *testing.T) {
	r, st := setupRunner(t)
	m := &Module{runner: r, db: st.DB}
	router := gin.New()
	router.POST("/runs", m.create)
	router.GET("/media/:token/:name", m.media)
	received := make(chan string, 5)
	var failChat atomic.Bool
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path != "/api/paas/v4/chat/completions" {
			t.Errorf("wrong endpoint %s", req.URL.Path)
			http.NotFound(w, req)
			return
		}
		var b map[string]any
		if err := json.NewDecoder(req.Body).Decode(&b); err != nil {
			t.Error(err)
			w.WriteHeader(400)
			return
		}
		if b["model"] != "vendor/glm-5.4-highspeed" || b["max_completion_tokens"] != nil {
			t.Errorf("wrong GLM request %+v", b)
		}
		received <- req.URL.Path
		if msgs, ok := b["messages"].([]any); ok && len(msgs) == 0 {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error":{"code":1210,"message":"messages must not be empty"}}`))
			return
		}
		content := "GLM54_OK"
		if b["response_format"] != nil {
			content = `{"sum":42,"label":"glm54"}`
		} else if failChat.Load() {
			content = "wrong"
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]any{"content": content}, "finish_reason": "stop"}}, "usage": map[string]int{"prompt_tokens": 20, "completion_tokens": 4, "total_tokens": 24}})
	}))
	defer gateway.Close()
	input := createInput{Model: "vendor/glm-5.4-highspeed", Suite: "glm-5.4-v1", APIKey: "mock-only", BaseURL: gateway.URL + "/api/paas/v4/chat/completions", CaseIDs: []string{"G54-JSON"}, ExplicitCapabilities: true, Declarations: map[string]bool{}}
	payload, _ := json.Marshal(input)
	resp := httptest.NewRecorder()
	router.ServeHTTP(resp, httptest.NewRequest(http.MethodPost, "/runs", bytes.NewReader(payload)))
	if resp.Code != 201 {
		t.Fatalf("create %d %s", resp.Code, resp.Body)
	}
	var run Run
	if err := json.Unmarshal(resp.Body.Bytes(), &run); err != nil {
		t.Fatal(err)
	}
	final := waitStatus(t, r, run.ID, 10*time.Second, runSucceeded, runFailed)
	if final.Status != runSucceeded || final.Model != input.Model || final.BaseURL != gateway.URL+"/api/paas/v4" {
		t.Fatalf("wrong run %+v", final)
	}
	if len(received) != 2 {
		t.Fatalf("expected gate+JSON actual requests got %d", len(received))
	}
	var rows []CaseResult
	if err := st.DB.Where("run_id = ?", run.ID).Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		if row.Status != suite.StatusPassed || row.EvidenceSHA == "" {
			t.Fatalf("selected case not executed/stored %+v", row)
		}
	}
	rep := m.buildReport(final, rows, false, "")
	if rep.Environment.Model != input.Model || rep.Standard != "智谱 GLM-5.4" {
		t.Fatalf("wrong report %+v", rep.Environment)
	}
	failChat.Store(true)
	input.CaseIDs = append(input.CaseIDs, "G54-STUDIO-MESSAGES-EMPTY")
	payload, _ = json.Marshal(input)
	second := httptest.NewRecorder()
	router.ServeHTTP(second, httptest.NewRequest(http.MethodPost, "/runs", bytes.NewReader(payload)))
	if second.Code != 201 || json.Unmarshal(second.Body.Bytes(), &run) != nil {
		t.Fatalf("create negative run %d %s", second.Code, second.Body)
	}
	waitStatus(t, r, run.ID, 10*time.Second, runSucceeded, runFailed)
	var failedGate, selected, optional CaseResult
	if err := st.DB.Where("run_id = ? AND case_id = ?", run.ID, "G54-CHAT").First(&failedGate).Error; err != nil {
		t.Fatal(err)
	}
	if err := st.DB.Where("run_id = ? AND case_id = ?", run.ID, "G54-JSON").First(&selected).Error; err != nil {
		t.Fatal(err)
	}
	if err := st.DB.Where("run_id = ? AND case_id = ?", run.ID, "G54-STUDIO-MESSAGES-EMPTY").First(&optional).Error; err != nil {
		t.Fatal(err)
	}
	if failedGate.Status != suite.StatusFailed || selected.Status != suite.StatusPassed || selected.EvidenceSHA == "" ||
		optional.Status != suite.StatusPassed || optional.EvidenceSHA == "" || len(received) != 5 {
		t.Fatal("a failed GLM chat probe must leave evidence and allow the remaining selections to execute")
	}
	for _, name := range []string{"glm54-grid.png", "glm54-fixture.pdf", "glm54-clip-a.mp4"} {
		res := httptest.NewRecorder()
		router.ServeHTTP(res, httptest.NewRequest("GET", "/media/"+final.MediaToken+"/"+name, nil))
		if res.Code != 200 || res.Body.Len() == 0 {
			t.Fatalf("media %s %d", name, res.Code)
		}
		bad := httptest.NewRecorder()
		router.ServeHTTP(bad, httptest.NewRequest("GET", "/media/wrong-token/"+name, nil))
		if bad.Code != 404 {
			t.Fatalf("unsigned media accessible %d", bad.Code)
		}
	}
	for _, invalid := range []string{"", strings.Repeat("x", 65)} {
		input.Model = invalid
		body, _ := json.Marshal(input)
		res := httptest.NewRecorder()
		router.ServeHTTP(res, httptest.NewRequest("POST", "/runs", bytes.NewReader(body)))
		if res.Code != 400 {
			t.Fatalf("bad model accepted %d", res.Code)
		}
	}
}

func TestNormalizeGatewayNativeGLMEndpoints(t *testing.T) {
	for _, tc := range [][2]string{
		{"https://open.bigmodel.cn/api/paas/v4", "https://open.bigmodel.cn/api/paas/v4"},
		{"https://open.bigmodel.cn/api/coding/paas/v4/", "https://open.bigmodel.cn/api/coding/paas/v4"},
		{"https://api.z.ai/api/paas/v4/chat/completions", "https://api.z.ai/api/paas/v4"},
		{"https://api.example.com", "https://api.example.com/v1"},
		{"https://api.example.com/v1/", "https://api.example.com/v1"},
		{"https://api.example.com/openai", "https://api.example.com/openai"},
		{"https://api.example.com/v1/chat/completions", "https://api.example.com/v1"},
	} {
		if got := normalizeBaseURL(tc[0]); got != tc[1] {
			t.Errorf("normalizeBaseURL(%q)=%q; want %q", tc[0], got, tc[1])
		}
	}
}
