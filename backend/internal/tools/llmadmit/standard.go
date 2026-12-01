package llmadmit

import (
	"strings"

	"nicetools/backend/internal/tools/llmadmit/k3"
)

func standardAcceptsModel(standard, model string, source Run) bool {
	model = strings.ToLower(strings.TrimSpace(model))
	if source.ID != "" && standard == source.Suite && model == strings.ToLower(strings.TrimSpace(source.Model)) {
		// A historic run may already carry a Pro model on the old suite.
		return true
	}
	switch {
	case k3.IsProSuite(standard):
		return model == k3.ProModel
	case k3.IsK3Suite(standard):
		// Legacy supplier aliases remain usable. Models explicitly named as Pro require the Pro standard.
		return !strings.HasPrefix(model, k3.ProModel)
	default:
		return true
	}
}

// The diagnostic revisions keep the existing administrator defaults.
// Run records still store the exact execution suite and snapshot their policy.
func caseConfigSuiteID(id string) string {
	switch id {
	case k3.K3V2SuiteID:
		return "k3-v1"
	case k3.ProV22SuiteID:
		return k3.ProV21SuiteID
	default:
		return id
	}
}
