package llmadmit

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"nicetools/backend/internal/model"
	"nicetools/backend/internal/tools/llmadmit/k3"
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
		p := planComparison(run, item, true)
		if !p.Eligible || p.MaxTokens != 1024 {
			t.Fatalf("plan %+v", p)
		}
		result := executeComparison(context.Background(), run, item, p, key, official.URL)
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
	for _, item := range k3.Suite().Cases {
		p := planComparison(run, item, true)
		if item.ID == "M-B7" && p.Eligible {
			t.Fatal("expensive case enabled")
		}
		if item.ID == "M-02" {
			result := executeComparison(context.Background(), run, item, p, "official-test", redirect.URL)
			if result.Official.HTTP != 307 || result.Status != "官方请求不可用" {
				t.Fatalf("redirect %+v", result)
			}
		}
	}
}
