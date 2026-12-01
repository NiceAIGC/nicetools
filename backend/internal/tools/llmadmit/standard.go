package llmadmit

import "nicetools/backend/internal/tools/llmadmit/k3"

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
