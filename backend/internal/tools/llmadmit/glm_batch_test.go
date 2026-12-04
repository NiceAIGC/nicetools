package llmadmit

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

func TestGLMBatchPersistsBothHTTPResultsForPositiveAndNegativeCases(t *testing.T) {
	r, store := setupRunner(t)
	m := &Module{runner: r, db: store.DB}
	cases, err := glmBatchCases("selected", []string{"G54-CHAT", "G54-STUDIO-MESSAGES-EMPTY"})
	if err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	newTarget := func(model, key string) suite.Target {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			calls.Add(1)
			var body struct {
				Model    string
				Messages []json.RawMessage
			}
			if json.NewDecoder(req.Body).Decode(&body) != nil || body.Model != model || req.Header.Get("Authorization") != "Bearer "+key {
				t.Error("incorrect wire request")
			}
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("X-Request-ID", "wire-"+model)
			if len(body.Messages) == 0 {
				w.WriteHeader(400)
				_, _ = fmt.Fprint(w, `{"error":{"code":"1210","message":"invalid messages"}}`)
				return
			}
			_, _ = fmt.Fprint(w, `{"choices":[{"message":{"content":"GLM54_OK"},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":4,"total_tokens":24}}`)
		}))
		t.Cleanup(server.Close)
		return suite.Target{BaseURL: server.URL, Model: model, APIKey: key}
	}
	supplier, official := newTarget("vendor-glm", "fixture-supplier-key"), newTarget("glm-5.4", "fixture-official-key")
	batch := glmBatch{RunID: "local-paired", UserID: 1, State: "running"}
	if err = m.db.Create(&batch).Error; err != nil {
		t.Fatal(err)
	}
	client := suite.NewNoRedirectClient()
	err = m.executeGLMBatch(batch, supplier.Model, official, cases, func(item suite.Case, side string) suite.Outcome {
		target := supplier
		if side == "official" {
			target = official
		}
		return evaluateGLMSide(context.Background(), item, target, nil, client, supplier.APIKey, official.APIKey)
	})
	if err != nil || calls.Load() != 4 {
		t.Fatalf("calls=%d err=%v", calls.Load(), err)
	}
	var rows []officialComparison
	if err = m.db.Where("batch_id = ?", batch.ID).Order("id").Find(&rows).Error; err != nil || len(rows) != 2 {
		t.Fatalf("results=%d err=%v", len(rows), err)
	}
	for index, row := range rows {
		if row.Status != "兼容" || row.GLM == nil {
			t.Fatalf("incompatible result %s", row.Status)
		}
		for _, side := range []suite.Outcome{row.GLM.Supplier, row.GLM.Official} {
			if len(side.Evidence) != 1 {
				t.Fatal("missing wire evidence")
			}
			e := side.Evidence[0]
			want := []int{200, 400}[index]
			if e.Result.HTTPStatus != want || e.Result.RequestID == "" || e.Result.Raw == "" || e.Request == "" || (index == 0 && e.Result.Usage == nil) {
				t.Fatalf("incomplete response evidence %+v", e)
			}
		}
	}
	blob, _ := json.Marshal(rows)
	if strings.Contains(string(blob), supplier.APIKey) || strings.Contains(string(blob), official.APIKey) {
		t.Fatal("credential in report")
	}
}

func TestGLMBatchScopes(t *testing.T) {
	for _, tc := range []struct {
		mode  string
		ids   []string
		count int
	}{
		{"default", nil, 32}, {"all", nil, 98},
		{"selected", []string{"G54-LONG-OUTPUT", "G54-CHAT", "G54-CHAT"}, 2},
	} {
		cases, err := glmBatchCases(tc.mode, tc.ids)
		if err != nil || len(cases) != tc.count {
			t.Fatalf("%s: %d, %v", tc.mode, len(cases), err)
		}
	}
	if _, err := glmBatchCases("selected", []string{"missing"}); err == nil {
		t.Fatal("invalid case accepted")
	}
}

func TestGLMBatchResumeKeepsCompletedAndDoesNotRebillUncertainSide(t *testing.T) {
	r, store := setupRunner(t)
	m := &Module{db: store.DB, runner: r}
	cases, err := glmBatchCases("selected", []string{"G54-CHAT", "G54-JSON", "G54-SSE"})
	if err != nil {
		t.Fatal(err)
	}
	job := glmBatch{RunID: "batch-source", UserID: 1, State: "running"}
	for _, item := range cases {
		job.CaseIDs = append(job.CaseIDs, item.ID)
	}
	if err = m.db.Create(&job).Error; err != nil {
		t.Fatal(err)
	}
	official := suite.Target{Model: "glm-5.4", BaseURL: "https://official.example.test/v4"}
	var calls []string
	pass := suite.Outcome{Status: suite.StatusPassed, Evidence: []suite.Evidence{{Request: "proof", Result: suite.CallResult{HTTPStatus: 200, RequestID: "req-1"}}}}
	var writeErr error
	err = m.executeGLMBatch(job, "vendor-alias", official, cases, func(item suite.Case, side string) suite.Outcome {
		calls = append(calls, item.ID+"/"+side)
		if side == "supplier" {
			writeErr = m.db.Model(&glmBatch{}).Where("id = ?", job.ID).Update("state", "pausing").Error
		}
		return pass
	})
	if err != nil || writeErr != nil {
		t.Fatalf("first run: %v / %v", err, writeErr)
	}
	var saved glmBatch
	if err = m.db.First(&saved, job.ID).Error; err != nil || saved.State != "paused" {
		t.Fatalf("pause: %+v %v", saved, err)
	}
	uncertain := officialComparison{BatchID: job.ID, RunID: job.RunID, CaseID: cases[1].ID,
		GLM: &glmComparisonEvidence{Supplier: pass, InFlight: "official"}}
	if err = m.db.Create(&uncertain).Error; err != nil {
		t.Fatal(err)
	}
	if err = m.db.Model(&saved).Update("state", "running").Error; err != nil {
		t.Fatal(err)
	}
	if err = m.executeGLMBatch(saved, "vendor-alias", official, cases, func(item suite.Case, side string) suite.Outcome {
		calls = append(calls, item.ID+"/"+side)
		return pass
	}); err != nil {
		t.Fatal(err)
	}
	want := []string{cases[0].ID + "/supplier", cases[0].ID + "/official", cases[2].ID + "/supplier", cases[2].ID + "/official"}
	if !reflect.DeepEqual(calls, want) {
		t.Fatalf("calls %v, want %v", calls, want)
	}
	var rows []officialComparison
	if err = m.db.Where("batch_id = ?", job.ID).Order("id").Find(&rows).Error; err != nil || len(rows) != 3 {
		t.Fatalf("report: %d %v", len(rows), err)
	}
	if rows[0].Status != "兼容" || rows[1].Status != "证据不足" || rows[2].Status != "兼容" ||
		rows[0].GLM.Official.Evidence[0].Result.RequestID != "req-1" || rows[1].GLM.Supplier.Evidence[0].Request != "proof" {
		t.Fatal("invalid final statuses or evidence missing")
	}
	if err = m.db.First(&saved, job.ID).Error; err != nil || saved.State != "completed" {
		t.Fatalf("finish: %+v %v", saved, err)
	}
}
