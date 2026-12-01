package llmadmit

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"nicetools/backend/internal/tools/llmadmit/k3"
	"nicetools/backend/internal/tools/llmadmit/suite"
)

func TestProVideoRecheckPreservesOriginalReport(t *testing.T) {
	r, st := setupRunner(t)
	var requests atomic.Int32
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		answer := "视频的主体颜色是红色。"
		if requests.Add(1) == 2 {
			answer = "没有红色，主体为蓝色。"
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprintf(w, `{"object":"chat.completion","choices":[{"message":{"content":%q},"finish_reason":"stop"}]}`, answer)
	}))
	defer gateway.Close()
	run := Run{ID: "video-original", Suite: k3.ProV2SuiteID, Model: k3.ProModel, BaseURL: gateway.URL,
		Status: runFailed, Verdict: "1 项未通过", CreatedAt: time.Now()}
	if err := st.DB.Create(&run).Error; err != nil {
		t.Fatal(err)
	}
	row := CaseResult{RunID: run.ID, CaseID: "M-30", Status: suite.StatusFailed, Summary: "原始颜色裁决"}
	if err := st.DB.Create(&row).Error; err != nil {
		t.Fatal(err)
	}
	attempt, err := r.StartCaseRecheck(run.ID, row.CaseID, false)
	if err != nil {
		t.Fatal(err)
	}
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); {
		if err := st.DB.First(&attempt, attempt.ID).Error; err != nil {
			t.Fatal(err)
		}
		if attempt.FinishedAt != nil {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if attempt.Status != suite.StatusPassed || requests.Load() != 2 {
		t.Fatalf("unexpected recheck: status=%s requests=%d", attempt.Status, requests.Load())
	}
	var original CaseAttempt
	if err := st.DB.Where("run_id = ? AND case_id = ? AND attempt_no = 0", run.ID, row.CaseID).First(&original).Error; err != nil ||
		original.Status != row.Status || original.Summary != row.Summary {
		t.Fatalf("historical snapshot changed: %v, %+v", err, original)
	}
	var saved CaseResult
	if err := st.DB.First(&saved, row.ID).Error; err != nil || saved.Status != row.Status || saved.Summary != row.Summary {
		t.Fatalf("original case changed: %v, %+v", err, saved)
	}
	savedRun, err := r.loadRun(run.ID)
	if err != nil || savedRun.Status != run.Status || savedRun.Verdict != run.Verdict {
		t.Fatalf("original verdict changed: %v, %s", err, savedRun.Verdict)
	}
}
