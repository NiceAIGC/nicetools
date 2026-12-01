package llmadmit

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"nicetools/backend/internal/tools/llmadmit/k3"
	"nicetools/backend/internal/tools/llmadmit/suite"
)

func TestAdmissionStandardsPreserveCaseIDsAndLevels(t *testing.T) {
	legacy, v1, v2 := k3.Suite(), k3.ProSuite(), k3.ProV2Suite()
	if len(legacy.Cases) != 89 || len(v1.Cases) != len(legacy.Cases) || len(v2.Cases) != len(legacy.Cases) {
		t.Fatal("catalog changed")
	}
	restored := map[string]bool{"M-18": true, "M-30": true, "M-38": true, "M-39": true}
	for i, cs := range v2.Cases {
		old := v1.Cases[i]
		if cs.ID != legacy.Cases[i].ID || cs.ID != old.ID || cs.DefaultSkip != old.DefaultSkip {
			t.Fatalf("unexpected catalog drift on %s", cs.ID)
		}
		want := old.Level
		if restored[cs.ID] {
			want = suite.LevelRequired
		}
		if cs.Level != want {
			t.Fatalf("%s level = %s, want %s", cs.ID, cs.Level, want)
		}
	}
}

func TestAdmissionModelAndStandardAreIndependent(t *testing.T) {
	r, st := setupRunner(t)
	m := &Module{runner: r, db: st.DB}
	router := gin.New()
	router.POST("/runs", m.create)

	for _, tc := range []struct {
		model, standard, budgetField, otherBudgetField string
	}{
		{"kimi-k3.1-pro-highspeed", k3.ProV22SuiteID, "max_completion_tokens", "max_tokens"},
		{"  Vendor/Custom_K3.1:Preview  ", k3.K3V2SuiteID, "max_tokens", "max_completion_tokens"},
		{k3.ProModel, "k3-v1", "max_tokens", "max_completion_tokens"},
	} {
		t.Run(tc.standard, func(t *testing.T) {
			sent := make(chan map[string]any, 4)
			gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				if req.URL.Path == "/v1/models" {
					_ = json.NewEncoder(w).Encode(map[string]any{"data": []map[string]string{{"id": tc.model}}})
					return
				}
				if req.URL.Path != "/v1/chat/completions" {
					http.NotFound(w, req)
					return
				}
				var body map[string]any
				if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
					t.Error(err)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				sent <- body
				_, _ = w.Write([]byte(`{"object":"chat.completion","choices":[{"message":{"content":"OK"},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":4,"total_tokens":24}}`))
			}))
			defer gateway.Close()
			input := createInput{Model: tc.model, Suite: tc.standard, APIKey: "mock-only", BaseURL: gateway.URL,
				CaseIDs: []string{"M-02"}}
			doRequest := func() *httptest.ResponseRecorder {
				payload, err := json.Marshal(input)
				if err != nil {
					t.Fatal(err)
				}
				req := httptest.NewRequest(http.MethodPost, "/runs", bytes.NewReader(payload))
				req.Header.Set("Content-Type", "application/json")
				resp := httptest.NewRecorder()
				router.ServeHTTP(resp, req)
				return resp
			}
			resp := doRequest()
			if resp.Code != http.StatusCreated {
				t.Fatalf("creation status=%d body=%s", resp.Code, resp.Body)
			}
			var created Run
			if err := json.Unmarshal(resp.Body.Bytes(), &created); err != nil {
				t.Fatal(err)
			}
			final := waitStatus(t, r, created.ID, 5*time.Second, runSucceeded, runFailed)
			if final.Status != runSucceeded || final.Model != tc.model || final.Suite != tc.standard || final.CaseIDs != "M-02" {
				t.Fatalf("unexpected run: status=%s model=%q standard=%q scope=%s", final.Status, final.Model, final.Suite, final.CaseIDs)
			}
			if len(sent) != 3 {
				t.Fatalf("expected two gate completions and one M-02 completion, got %d", len(sent))
			}
			for i := range 3 {
				body := <-sent
				if _, hasOtherBudget := body[tc.otherBudgetField]; body["model"] != tc.model || body[tc.budgetField] == nil || hasOtherBudget {
					t.Fatalf("request %d changed model or used another standard: %+v", i+1, body)
				}
			}
			var rows []CaseResult
			if err := st.DB.Where("run_id = ?", final.ID).Find(&rows).Error; err != nil {
				t.Fatal(err)
			}
			report := m.buildReport(final, rows, false, "")
			if report.Environment.Model != tc.model || report.Environment.Suite != tc.standard || report.Standard != r.suites[tc.standard].Name {
				t.Fatalf("report lost the model or selected standard: %+v", report.Environment)
			}
			for _, invalid := range []string{" \t ", strings.Repeat("模", 65)} {
				input.Model = invalid
				if resp := doRequest(); resp.Code != http.StatusBadRequest {
					t.Fatalf("invalid model accepted: status=%d", resp.Code)
				}
			}
		})
	}
}
