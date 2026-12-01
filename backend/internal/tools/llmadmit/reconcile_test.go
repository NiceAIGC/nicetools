package llmadmit

import (
	"fmt"
	"testing"
	"time"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

func TestSelectedResultsReconcileAcrossExecutionAndReport(t *testing.T) {
	r, st := setupRunner(t)
	s := suite.Suite{ID: "result-count-fixture", Name: "Mock"}
	for _, id := range []string{"G1", "G2"} {
		s.Cases = append(s.Cases, suite.Case{ID: id, Group: suite.GroupGate, Level: suite.LevelGate, Run: func(*suite.CaseCtx) suite.Outcome {
			return suite.Outcome{Status: suite.StatusPassed}
		}})
	}
	var ids []string
	for i := 0; i < 89; i++ {
		id := fmt.Sprintf("T-%02d", i)
		ids = append(ids, id)
		s.Cases = append(s.Cases, suite.Case{ID: id, Group: suite.GroupFormat, Level: suite.LevelRecord, Run: func(*suite.CaseCtx) suite.Outcome {
			switch i % 6 {
			case 0:
				return suite.Outcome{Status: suite.StatusPassed}
			case 1:
				return suite.Outcome{Status: suite.StatusFailed}
			case 2:
				return suite.Outcome{Status: suite.StatusSkipped, Metrics: map[string]any{"assessment": "observation"}}
			case 3:
				return suite.Outcome{Status: suite.StatusSkipped, Metrics: map[string]any{"assessment": "inconclusive"}}
			case 4:
				return suite.Outcome{Status: suite.StatusSkipped}
			default:
				return suite.Outcome{Status: suite.StatusExempt}
			}
		}})
	}
	r.suites[s.ID] = s
	for _, size := range []int{1, 2, 45, 89} {
		t.Run(fmt.Sprint(size), func(t *testing.T) {
			run, err := r.StartWithCases("tester", s, suite.Target{BaseURL: "https://example.test", Model: "kimi-k3.1-pro-highspeed"}, "", "", nil, nil, ids[:size])
			if err != nil {
				t.Fatal(err)
			}
			finished := waitStatus(t, r, run.ID, 10*time.Second, runSucceeded, runFailed)
			var rows []CaseResult
			if err := st.DB.Where("run_id = ?", run.ID).Order("seq ASC").Find(&rows).Error; err != nil {
				t.Fatal(err)
			}
			if len(rows) != size+2 {
				t.Fatalf("rows=%d", len(rows))
			}
			rep := (&Module{}).buildReport(finished, reconcileRunRows(finished, rows), true, "")
			got := rep.Quality.Selection
			if got.Total != size || got.Passed+got.Failed+got.Observation+got.Inconclusive+got.Unexecuted+got.Exempt != size ||
				rep.Quality.Gates.Total != 2 || rep.Summary.Passed+rep.Summary.Failed != got.Passed+got.Failed+2 ||
				got.Executed != got.Passed+got.Failed+got.Observation+got.Inconclusive {
				t.Fatalf("selection=%+v gates=%+v", got, rep.Quality.Gates)
			}
			for i, id := range ids[:size] {
				if c := rep.Cases[i+2]; c.CaseID != id || c.ResultStatus == "" || c.AutomaticGate {
					t.Fatalf("missing unique classified result for %s: %+v", id, c)
				}
			}
		})
	}
}

func TestMissingSelectedRowIsVisibleWithoutChangingEvidence(t *testing.T) {
	run := Run{ID: "partial", CaseIDs: "T-01,T-02", Status: runAborted}
	first := CaseResult{CaseID: "T-01", Status: suite.StatusPassed, EvidenceSHA: "unchanged"}
	rows := reconcileRunRows(run, []CaseResult{first, first, {CaseID: "unselected", Status: suite.StatusPassed}})
	scoreRun(&run, rows)
	if len(rows) != 2 || rows[0].EvidenceSHA != "unchanged" || rows[1].CaseID != "T-02" ||
		rows[1].ResultStatus != "unexecuted" || run.Quality.Selection.Unexecuted != 1 {
		t.Fatalf("rows=%+v selection=%+v", rows, run.Quality.Selection)
	}
}
