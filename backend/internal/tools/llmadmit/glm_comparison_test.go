package llmadmit

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"nicetools/backend/internal/tools/llmadmit/glm54"
	"nicetools/backend/internal/tools/llmadmit/suite"
)

func TestGLMPairUsesSameNegativeProbeAndIndependentCredentials(t *testing.T) {
	target := func(model, key string, reject bool) suite.Target {
		s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Authorization") != "Bearer "+key {
				t.Error("credential reached the wrong side")
			}
			var body map[string]json.RawMessage
			if json.NewDecoder(r.Body).Decode(&body) != nil || string(body["model"]) != `"`+model+`"` || string(body["messages"]) != "[]" {
				t.Error("request did not preserve the selected negative probe and target model")
			}
			w.Header().Set("Content-Type", "application/json")
			if reject {
				w.WriteHeader(400)
				_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"code": 1210, "message": "messages cannot be empty " + key}})
			} else {
				_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"accepted"},"finish_reason":"stop"}]}`))
			}
		}))
		t.Cleanup(s.Close)
		return suite.Target{BaseURL: s.URL, Model: model, APIKey: key}
	}
	supplier := target("custom-glm", "mock-supplier-secret", false)
	official := target("glm-5.4", "mock-official-secret", true)
	for _, item := range glm54.Suite().Cases {
		if item.ID != "G54-STUDIO-MESSAGES-EMPTY" {
			continue
		}
		pair := evaluateGLMPair(context.Background(), item, supplier, official, nil, suite.NewNoRedirectClient(), suite.NewNoRedirectClient())
		if got := glmComparisonStatus(pair.Official.Status, pair.Supplier.Status); got != "供应商异常" {
			t.Fatalf("unexpected classification %s", got)
		}
		if len(pair.Official.Evidence) != 1 || len(pair.Supplier.Evidence) != 1 ||
			pair.Official.Evidence[0].Result.HTTPStatus != 400 || pair.Supplier.Evidence[0].Result.HTTPStatus != 200 {
			t.Fatal("missing pair evidence")
		}
		raw, _ := json.Marshal(pair)
		if strings.Contains(string(raw), supplier.APIKey) || strings.Contains(string(raw), official.APIKey) {
			t.Fatal("credential leaked into evidence")
		}
		return
	}
	t.Fatal("negative probe missing")
}
