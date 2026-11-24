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
	switch standard {
	case k3.ProSuiteID, k3.ProV2SuiteID:
		return model == k3.ProModel
	case "k3-v1":
		// Legacy supplier aliases remain usable. Models explicitly named as Pro require the Pro standard.
		return !strings.HasPrefix(model, k3.ProModel)
	default:
		return true
	}
}
