package llmadmit

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"nicetools/backend/internal/tools/llmadmit/k3"
	"nicetools/backend/internal/tools/llmadmit/suite"
)

// executionGateway 是只验证「勾选即执行」的 Mock 网关：对所有正常请求返回结构完整的
// Chat / SSE / Responses / Messages 响应，不判断业务正误；超过 1 MiB 的请求体
// （视频体积探测）直接回 413，避免测试分配大内存。
type executionGateway struct {
	mu       sync.Mutex
	requests map[string]int
}

type mockRequest struct {
	Model         string           `json:"model"`
	Messages      []map[string]any `json:"messages"`
	Input         string           `json:"input"`
	MaxTokens     int              `json:"max_tokens"`
	MaxCompletion int              `json:"max_completion_tokens"`
	Stream        bool             `json:"stream"`
	StreamOptions map[string]any   `json:"stream_options"`
}

func (g *executionGateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	g.mu.Lock()
	if g.requests == nil {
		g.requests = map[string]int{}
	}
	g.requests[r.URL.Path]++
	g.mu.Unlock()
	w.Header().Set("X-Request-Id", "req-mock")
	if r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/models") {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"data":[{"id":"kimi-k3","context_length":262144},{"id":"kimi-k3.1-pro","context_length":262144}]}`)
		return
	}
	if r.ContentLength > 1<<20 {
		w.WriteHeader(http.StatusRequestEntityTooLarge)
		fmt.Fprint(w, `{"error":{"message":"mock: payload too large"}}`)
		return
	}
	var body mockRequest
	_ = json.NewDecoder(r.Body).Decode(&body)
	w.Header().Set("Content-Type", "application/json")
	switch {
	case strings.HasSuffix(r.URL.Path, "/responses"):
		fmt.Fprintf(w, `{"id":"resp_mock","object":"response","status":"completed","model":%q,"output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"OK"}]}],"usage":{"input_tokens":120,"output_tokens":2,"total_tokens":122,"input_tokens_details":{"cached_tokens":0}}}`, body.Model)
	case strings.HasSuffix(r.URL.Path, "/messages"):
		fmt.Fprintf(w, `{"id":"msg_mock","type":"message","role":"assistant","model":%q,"content":[{"type":"text","text":"OK"}],"stop_reason":"end_turn","usage":{"input_tokens":120,"output_tokens":2}}`, body.Model)
	case strings.HasSuffix(r.URL.Path, "/chat/completions"):
		g.chat(w, &body)
	default:
		http.NotFound(w, r)
	}
}

func (g *executionGateway) chat(w http.ResponseWriter, body *mockRequest) {
	prompt, isImage := extractPrompt(body.Messages)
	if strings.TrimSpace(prompt) == "" {
		prompt = body.Input
	}
	content := "我是 Kimi，由 Moonshot AI 研发。"
	if isImage {
		content = "左上角是红色，右上角是绿色，左下角是蓝色，右下角是黄色。"
	}
	if strings.Contains(prompt, "视频") || strings.Contains(prompt, "颜色") {
		content = "红色"
	}
	tokens := max(utf8.RuneCountInString(prompt), 1)
	usage := map[string]any{
		"prompt_tokens":             tokens,
		"completion_tokens":          24,
		"total_tokens":               tokens + 24,
		"prompt_tokens_details":     map[string]any{"cached_tokens": 0},
		"completion_tokens_details": map[string]any{"reasoning_tokens": 8},
	}
	finish := "stop"
	if (body.MaxTokens > 0 && body.MaxTokens <= 32) || (body.MaxCompletion > 0 && body.MaxCompletion <= 32) {
		finish = "length"
	}
	if !body.Stream {
		fmt.Fprintf(w, `{"id":"chatcmpl-mock","object":"chat.completion","model":%q,"choices":[{"message":{"role":"assistant","content":%q,"reasoning_content":"思考过程"},"finish_reason":%q}],"usage":%s}`,
			body.Model, content, finish, mustJSON(usage))
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	pieces := []string{"我是", " Kimi", "。"}
	for i, piece := range pieces {
		delta := map[string]any{"content": piece}
		if i == 0 {
			delta["reasoning_content"] = "思考"
		}
		chunk := map[string]any{"id": "chatcmpl-mock", "object": "chat.completion.chunk", "choices": []any{map[string]any{"delta": delta}}}
		if i == len(pieces)-1 {
			chunk["choices"] = []any{map[string]any{"delta": delta, "finish_reason": finish}}
		}
		fmt.Fprintf(w, "data: %s\n\n", mustJSON(chunk))
	}
	if body.StreamOptions != nil {
		fmt.Fprintf(w, "data: %s\n\n", mustJSON(map[string]any{"id": "chatcmpl-mock", "object": "chat.completion.chunk", "choices": []any{}, "usage": usage}))
	}
	fmt.Fprint(w, "data: [DONE]\n\n")
}

func mustJSON(v any) string {
	raw, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return string(raw)
}

// countingSuite 给每个用例套一层计数包装，证明用例函数确实进入了执行器。
func countingSuite(s suite.Suite, invoked map[string]int, mu *sync.Mutex) suite.Suite {
	wrapped := s
	wrapped.Cases = append([]suite.Case(nil), s.Cases...)
	for i := range wrapped.Cases {
		original, id := wrapped.Cases[i].Run, wrapped.Cases[i].ID
		wrapped.Cases[i].Run = func(ctx *suite.CaseCtx) suite.Outcome {
			mu.Lock()
			invoked[id]++
			mu.Unlock()
			return original(ctx)
		}
	}
	return wrapped
}

func TestCheckedCasesReachExecutorForK3AndPro(t *testing.T) {
	// M-B3 在检查点之间真实等待 300 秒，单独验证进入执行器（见下方子测试）。
	const slowCase = "M-B3"
	for _, tc := range []struct{ name, suiteID string }{{"K3", k3.K3V2SuiteID}, {"K3.1 Pro", k3.ProV22SuiteID}} {
		t.Run(tc.name, func(t *testing.T) {
			r, st := setupRunner(t)
			gateway := httptest.NewServer(&executionGateway{})
			defer gateway.Close()
			standard := r.suites[tc.suiteID]
			invoked, mu := map[string]int{}, &sync.Mutex{}
			r.suites[tc.suiteID] = countingSuite(standard, invoked, mu)

			ids := make([]string, 0, len(standard.Cases))
			for _, c := range standard.Cases {
				if c.Group == suite.GroupGate || c.ID == slowCase {
					continue
				}
				ids = append(ids, c.ID)
			}
			// 与界面一致：显式勾选、能力声明全部为 false，不得因此豁免任何勾选用例。
			target := suite.Target{BaseURL: gateway.URL, APIKey: "sk-test", Model: standard.DefaultModel}
			undeclared := map[string]bool{}
			for _, cap := range standard.Capabilities {
				undeclared[cap.Key] = false
			}
			run, err := r.startWithCases("tester", r.suites[tc.suiteID], target, suite.PresetAll, "", undeclared, nil, ids, "", true)
			if err != nil {
				t.Fatal(err)
			}
			final := waitStatus(t, r, run.ID, 180*time.Second, runSucceeded, runFailed)
			var rows []CaseResult
			if err := st.DB.Where("run_id = ?", run.ID).Order("seq").Find(&rows).Error; err != nil {
				t.Fatal(err)
			}
			if len(rows) != len(ids)+2 || final.DoneCases != len(rows) {
				t.Fatalf("rows=%d done=%d want=%d (selected %d + 2 gates)", len(rows), final.DoneCases, len(ids)+2, len(ids))
			}
			declared := r.declarations(final)
			for _, cap := range standard.Capabilities {
				if !declared[cap.Key] {
					t.Fatalf("勾选的能力用例未自动声明：%s", cap.Key)
				}
			}
			seen := map[string]bool{}
			for _, row := range rows {
				seen[row.CaseID] = true
				mu.Lock()
				calls := invoked[row.CaseID]
				mu.Unlock()
				if calls == 0 {
					t.Fatalf("%s 未进入执行器（status=%s summary=%q）", row.CaseID, row.Status, row.Summary)
				}
				if row.Status == suite.StatusExempt || strings.Contains(row.Summary, "能力声明未支持") || strings.Contains(row.Summary, "手动选择不测试") || row.Summary == "任务已结束，未执行" {
					t.Fatalf("%s 被提前豁免或跳过：%s %s", row.CaseID, row.Status, row.Summary)
				}
				written := row.CaseID == "M-51" || row.CaseID == "M-52"
				if written {
					if row.Status != suite.StatusSkipped || !strings.Contains(row.Summary, "书面回填") {
						t.Fatalf("%s 书面回填项应记录为跳过：%s %s", row.CaseID, row.Status, row.Summary)
					}
					continue
				}
				switch row.Status {
				case suite.StatusPassed, suite.StatusFailed:
				case suite.StatusSkipped:
					// 执行后的证据不足/观察必须留存请求证据，不得是空记录。
					var evidence []suite.Evidence
					if json.Unmarshal([]byte(row.Evidence), &evidence) != nil || len(evidence) == 0 {
						t.Fatalf("%s 记录为跳过但没有执行证据：%s", row.CaseID, row.Summary)
					}
				default:
					t.Fatalf("%s 状态异常：%s", row.CaseID, row.Status)
				}
			}
			for _, id := range ids {
				if !seen[id] {
					t.Fatalf("勾选用例未进入任务范围：%s", id)
				}
			}
		})
	}
}

// 慢用例 M-B3 只验证能进入执行器并发送请求，随即终止，不等待 300 秒。
func TestSlowCheckedCaseEntersExecutor(t *testing.T) {
	for _, tc := range []struct{ name, suiteID string }{{"K3", k3.K3V2SuiteID}, {"K3.1 Pro", k3.ProV22SuiteID}} {
		t.Run(tc.name, func(t *testing.T) {
			r, st := setupRunner(t)
			gateway := httptest.NewServer(&executionGateway{})
			defer gateway.Close()
			standard := r.suites[tc.suiteID]
			invoked, mu := map[string]int{}, &sync.Mutex{}
			r.suites[tc.suiteID] = countingSuite(standard, invoked, mu)
			target := suite.Target{BaseURL: gateway.URL, APIKey: "sk-test", Model: standard.DefaultModel}
			run, err := r.startWithCases("tester", r.suites[tc.suiteID], target, suite.PresetAll, "", nil, nil, []string{"M-B3"}, "", true)
			if err != nil {
				t.Fatal(err)
			}
			deadline := time.Now().Add(30 * time.Second)
			var row CaseResult
			for time.Now().Before(deadline) {
				st.DB.Where("run_id = ? AND case_id = ?", run.ID, "M-B3").First(&row)
				mu.Lock()
				calls := invoked["M-B3"]
				mu.Unlock()
				if row.Status == suite.StatusRunning && calls > 0 {
					break
				}
				time.Sleep(100 * time.Millisecond)
			}
			if err := r.Abort(run.ID, "tester"); err != nil {
				t.Fatal(err)
			}
			mu.Lock()
			calls := invoked["M-B3"]
			mu.Unlock()
			if calls == 0 || row.Status != suite.StatusRunning {
				t.Fatalf("M-B3 未进入执行器：invoked=%d status=%s summary=%q", calls, row.Status, row.Summary)
			}
		})
	}
}
