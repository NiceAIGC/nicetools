package llmadmit

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"nicetools/backend/internal/model"
	"nicetools/backend/internal/tools/llmadmit/k3"
	"nicetools/backend/internal/tools/llmadmit/suite"
)

func TestOfficialComparisonRoutesRequireActiveAdmin(t *testing.T) {
	runner, st := setupRunner(t)
	run := Run{ID: "permission-fixture", Suite: "k3-v1", Model: "kimi-k3", Status: runSucceeded}
	if err := st.DB.Create(&run).Error; err != nil {
		t.Fatal(err)
	}
	if err := st.DB.Create(&CaseResult{RunID: run.ID, CaseID: "M-02"}).Error; err != nil {
		t.Fatal(err)
	}
	m := &Module{runner: runner, db: st.DB}
	for _, tc := range []struct {
		name      string
		user      *model.User
		get, post int
	}{
		{"guest", nil, 403, 403},
		{"member", &model.User{Role: "user"}, 403, 403},
		{"disabled admin", &model.User{Role: "admin", Disabled: true}, 403, 403},
		{"admin without configured key", &model.User{Role: "admin"}, 200, 409},
	} {
		t.Run(tc.name, func(t *testing.T) {
			engine := gin.New()
			engine.Use(func(c *gin.Context) { c.Set("user", tc.user) })
			engine.GET("/:rid/:cid", m.getComparison)
			engine.POST("/:rid/:cid", m.startComparison)
			for _, check := range []struct {
				method string
				want   int
			}{{http.MethodGet, tc.get}, {http.MethodPost, tc.post}} {
				req := httptest.NewRequest(check.method, "/"+run.ID+"/M-02", strings.NewReader(`{"confirm":true}`))
				req.Header.Set("Content-Type", "application/json")
				w := httptest.NewRecorder()
				engine.ServeHTTP(w, req)
				if w.Code != check.want {
					t.Fatalf("%s returned HTTP %d, want %d: %s", check.method, w.Code, check.want, w.Body.String())
				}
			}
		})
	}
}

func TestOfficialComparisonSameBodyAndIndependentStorage(t *testing.T) {
	const key = "mock-official-key-private"
	var supplierBody, officialBody string
	supplier := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer mock-vendor" {
			t.Error("supplier received incorrect authorization")
		}
		b, _ := io.ReadAll(r.Body)
		supplierBody = string(b)
		fmt.Fprint(w, `{"object":"chat.completion","choices":[{"message":{"content":"{\"name\":\"北京\"}"},"finish_reason":"stop"}],"usage":{"prompt_tokens":8,"completion_tokens":9,"total_tokens":17}}`)
	}))
	defer supplier.Close()
	official := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+key {
			t.Error("official received incorrect authorization")
		}
		b, _ := io.ReadAll(r.Body)
		officialBody = string(b)
		w.Header().Set("X-Echo-Secret", key)
		fmt.Fprintf(w, `{"object":"chat.completion","choices":[{"message":{"content":"{\"name\":\"北京\",\"temp\":26}"},"finish_reason":"stop"}],"usage":{"prompt_tokens":8,"completion_tokens":12,"total_tokens":20},"debug":%q}`, key)
	}))
	defer official.Close()
	run := Run{ID: "comparison-source", Suite: "k3-v1", Model: "kimi-k3.1-pro", BaseURL: supplier.URL, APIKey: "mock-vendor", Status: runFailed, Verdict: "旧裁决"}
	for _, item := range k3.Suite().Cases {
		if item.ID != "M-17" {
			continue
		}
		p := planComparison(run, comparisonFixture(run.Model, item.ID, "/chat/completions", `"max_tokens":1024,"messages":[]`), true)
		if !p.Eligible || p.Requests[0].MaxTokens != 1024 {
			t.Fatalf("plan %+v", p)
		}
		result := executeComparison(context.Background(), run, item.ID, p.Requests[0], key, official.URL+"/v1")
		if supplierBody != officialBody || supplierBody == "" || !strings.Contains(supplierBody, "kimi-k3.1-pro") {
			t.Fatal("wire requests were not identical")
		}
		if result.Status != "存在差异" || result.Supplier.ExpectedFields == nil || *result.Supplier.ExpectedFields || !*result.Official.ExpectedFields {
			t.Fatalf("comparison %+v", result)
		}
		_, st := setupRunner(t)
		if err := st.DB.Create(&run).Error; err != nil {
			t.Fatal(err)
		}
		initial := CaseResult{RunID: run.ID, CaseID: item.ID, Status: "failed", Summary: "旧结果"}
		if err := st.DB.Create(&initial).Error; err != nil {
			t.Fatal(err)
		}
		for i := 0; i < 2; i++ {
			result.ID = 0
			if err := st.DB.Create(&result).Error; err != nil {
				t.Fatal(err)
			}
		}
		var records []officialComparison
		if err := st.DB.Find(&records).Error; err != nil || len(records) != 2 {
			t.Fatalf("history %v %v", records, err)
		}
		data, _ := json.Marshal(records)
		if strings.Contains(string(data), key) || strings.Contains(string(data), "mock-vendor") {
			t.Fatal("credentials leaked")
		}
		var unchanged Run
		var actual CaseResult
		st.DB.First(&unchanged, "id = ?", run.ID)
		st.DB.First(&actual, initial.ID)
		if unchanged.Verdict != "旧裁决" || actual.Summary != "旧结果" {
			t.Fatal("source report modified")
		}
		return
	}
	t.Fatal("case M-17 missing")
}

func TestOfficialUnavailableAndNoRedirect(t *testing.T) {
	for _, official := range []comparisonSample{{HTTP: 429}, {HTTP: 403}, {Error: "transport"}} {
		status, _ := compareObservations(comparisonSample{HTTP: 200}, official)
		if status != "官方请求不可用" {
			t.Fatal(status)
		}
	}
	sink := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Error("redirect followed") }))
	defer sink.Close()
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, sink.URL, 307) }))
	defer redirect.Close()
	run := Run{Suite: "k3-v1", Model: "kimi-k3", BaseURL: redirect.URL, APIKey: "test", Status: runSucceeded}
	rejected := planComparison(run, comparisonFixture(run.Model, "arbitrary", "/chat/completions", `"max_tokens":50000,"messages":[]`), true)
	if rejected.Eligible {
		t.Fatal("expensive request enabled")
	}
	p := planComparison(run, comparisonFixture(run.Model, "arbitrary", "/chat/completions", `"max_tokens":32,"messages":[]`), true)
	result := executeComparison(context.Background(), run, "arbitrary", p.Requests[0], "official-test", redirect.URL+"/v1")
	if result.Official.HTTP != 307 || result.Status != "官方请求不可用" {
		t.Fatalf("redirect %+v", result)
	}
}

func TestOfficialComparisonNegativeProbes(t *testing.T) {
	for _, tc := range []struct {
		id, field, message string
	}{
		{"M-15", "reasoning_effort", "reasoning_effort medium is invalid"},
		{"M-27", "tool_choice", "tool_choice 'specified' is incompatible with thinking enabled"},
	} {
		t.Run(tc.id, func(t *testing.T) {
			var requests []string
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				body, _ := io.ReadAll(r.Body)
				requests = append(requests, string(body))
				if r.Header.Get("Authorization") == "Bearer mock-official" {
					w.WriteHeader(http.StatusBadRequest)
					fmt.Fprintf(w, `{"error":{"message":%q}}`, tc.message)
					return
				}
				fmt.Fprint(w, `{"object":"chat.completion","choices":[{"message":{"content":"OK"},"finish_reason":"stop"}]}`)
			}))
			defer server.Close()
			run := Run{Suite: k3.ProV22SuiteID, Model: "kimi-k3.1-pro", Status: runSucceeded, BaseURL: server.URL, APIKey: "mock-vendor"}
			for _, item := range k3.ProV22Suite().Cases {
				if item.ID != tc.id {
					continue
				}
				fields := `"max_completion_tokens":32,"reasoning_effort":"medium","messages":[]`
				if tc.id == "M-27" {
					fields = `"max_tokens":512,"tool_choice":{"type":"function"},"messages":[]`
				}
				p := planComparison(run, comparisonFixture(run.Model, item.ID, "/chat/completions", fields), true)
				if !p.Eligible {
					t.Fatalf("unsupported: %s", p.Reason)
				}
				res := executeComparison(context.Background(), run, item.ID, p.Requests[0], "mock-official", server.URL+"/v1")
				if len(requests) != 2 || requests[0] != requests[1] || !strings.Contains(requests[0], tc.field) {
					t.Fatalf("expected two identical requests for %s", tc.field)
				}
				if res.Status != "存在差异" || res.Official.ProbeRejected == nil || !*res.Official.ProbeRejected {
					t.Fatalf("comparison %+v", res)
				}
				if status, _ := compareObservations(res.Official, res.Official); status != "可比指标一致" {
					t.Fatal(status)
				}
				if tc.id == "M-27" {
					provider := res.Official
					provider.RejectionCause = "未声明函数"
					if status, _ := compareObservations(provider, res.Official); status != "存在差异" {
						t.Fatal(status)
					}
				}
				return
			}
			t.Fatal("missing suite case")
		})
	}
}

func comparisonFixture(model, id, endpoint, fields string) CaseResult {
	body := `{"model":` + strconv.Quote(model) + `,` + fields + `}`
	var object map[string]json.RawMessage
	_ = json.Unmarshal([]byte(body), &object)
	data, _ := json.Marshal(object)
	ev, _ := json.Marshal([]suite.Evidence{{Label: "fixture", Request: string(data), Result: suite.CallResult{Endpoint: endpoint, RequestSHA: sha256Of(string(data))}}})
	return CaseResult{CaseID: id, Name: id, Evidence: string(ev)}
}

func TestComparisonPlanRejectsTamperedAndTruncatedEvidence(t *testing.T) {
	run := Run{Suite: k3.ProV22SuiteID, Model: "kimi-k3.1-pro", Status: runSucceeded, BaseURL: "https://mock.example/v1"}
	row := comparisonFixture(run.Model, "not-in-any-list", "/chat/completions", `"max_completion_tokens":128,"messages":[]`)
	p := planComparison(run, row, true)
	if !p.Eligible || len(p.Requests) != 1 {
		t.Fatalf("plan %+v", p)
	}
	row.Evidence = strings.Replace(row.Evidence, "128", "256", 1)
	if planComparison(run, row, true).Eligible {
		t.Fatal("tampered payload became eligible")
	}
	row = comparisonFixture(run.Model, "arbitrary", "/chat/completions", `"max_completion_tokens":128,"messages":[],"previous_response_id":"abc"`)
	if planComparison(run, row, true).Eligible {
		t.Fatal("stateful request became eligible")
	}
}

func TestComparisonReplaysByProtocol(t *testing.T) {
	for _, tc := range []struct{ name, providerPath, officialPath, fields, response string }{
		{"chat", "/v1/chat/completions", "/v1/chat/completions", `"max_tokens":64,"stream":true,"messages":[]`,
			"data: {\"choices\":[{\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"},
		{"responses", "/v1/responses", "/v1/responses", `"max_output_tokens":64,"input":"hello"`,
			`{"object":"response","status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"ok"}]}],"usage":{"input_tokens":5,"output_tokens":1,"total_tokens":6}}`},
		{"messages", "/v1/messages", "/anthropic/v1/messages", `"max_tokens":64,"messages":[]`,
			`{"type":"message","stop_reason":"end_turn","content":[{"type":"text","text":"ok"}],"usage":{"input_tokens":5,"output_tokens":1,"cache_read_input_tokens":0}}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			wire := make(chan string, 2)
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				body, _ := io.ReadAll(r.Body)
				wire <- string(body)
				want := tc.providerPath
				switch r.Header.Get("Authorization") {
				case "Bearer mock-official":
					want = tc.officialPath
				case "Bearer mock-vendor":
				default:
					t.Error("unexpected authorization")
				}
				if r.URL.Path != want {
					t.Errorf("expected %s, got %s", want, r.URL.Path)
				}
				fmt.Fprint(w, tc.response)
			}))
			defer server.Close()
			run := Run{Suite: k3.ProV22SuiteID, Model: "kimi-k3.1-pro", BaseURL: server.URL + "/v1", APIKey: "mock-vendor", Status: runSucceeded}
			endpoint := server.URL + tc.providerPath
			if tc.name == "chat" {
				endpoint = "/chat/completions"
			}
			p := planComparison(run, comparisonFixture(run.Model, "future-id", endpoint, tc.fields), true)
			if !p.Eligible {
				t.Fatalf("plan %+v", p)
			}
			result := executeComparison(context.Background(), run, "future-id", p.Requests[0], "mock-official", server.URL+"/v1")
			if len(wire) != 2 {
				t.Fatalf("calls %d", len(wire))
			}
			if <-wire != <-wire {
				t.Fatal("different wire bodies")
			}
			if result.Status != "可比指标一致" || !result.Official.ContentPresent || result.Protocol != tc.name {
				t.Fatalf("result %+v", result)
			}
		})
	}
}
