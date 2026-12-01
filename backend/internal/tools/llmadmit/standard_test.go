package llmadmit

import (
	"testing"

	"nicetools/backend/internal/tools/llmadmit/k3"
	"nicetools/backend/internal/tools/llmadmit/suite"
)

func TestAdmissionStandardsPreserveCaseIDsAndModelCompatibility(t *testing.T) {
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
	if !standardAcceptsModel(k3.ProV2SuiteID, k3.ProModel, Run{}) ||
		standardAcceptsModel(k3.ProV2SuiteID, "kimi-k3", Run{}) ||
		standardAcceptsModel(legacy.ID, k3.ProModel, Run{}) ||
		!standardAcceptsModel(legacy.ID, k3.ProModel, Run{ID: "old", Suite: legacy.ID, Model: k3.ProModel}) {
		t.Fatal("model or historic retest compatibility changed")
	}
}
