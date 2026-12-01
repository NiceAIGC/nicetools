package k3

import (
	"regexp"
	"strings"
)

type videoColorAssessment uint8

const (
	videoColorUnclear videoColorAssessment = iota
	videoColorWrong
	videoColorExact
	videoColorVerbose
)

const videoColorSubject = `(?:(?:这段)?视频(?:的)?(?:主体(?:颜色)?|主色(?:调)?|画面(?:主体|主色)?)|主体(?:颜色)?|画面(?:主体|主色)?|主色(?:调)?)`
const videoColorName = `(?:纯|深|浅)?(红|蓝|绿|黄|黑|白|紫|橙|灰|棕|粉)色?`

var (
	videoColorConclusion = regexp.MustCompile(`^(?:(?:所以|因此|可见|结论|答案)[:：]?[ \t]*)?(?:` + videoColorSubject + `(?:为|是|呈现出|呈现|呈|[:：]))?[ \t]*` + videoColorName + `$`)
	videoColorNegation   = regexp.MustCompile(`^(?:` + videoColorSubject + `)?(?:不是|并非|并没有|没有|未见|不含)(?:出现)?(?:任何)?` + videoColorName + `(?:出现)?$`)
	videoColorCorrection = regexp.MustCompile(`^(?:而是|实际是)` + videoColorName + `$`)
	videoColorHedge      = regexp.MustCompile(`^(?:我)?(?:(?:无法|不能|难以)(?:判断|确定|辨认|辨别)|不确定)|^(?:或者|或是|或|也可能是)` + videoColorName + `$`)
)

// Recognize explicit color conclusions rather than picking a color word out of prose.
// A negative mention never counts as a positive identification.
func assessVideoColor(content, want string) videoColorAssessment {
	answer := strings.Trim(strings.ToLower(content), " \t\r\n。.!！")
	switch answer {
	case "红", "红色", "red":
		if want == "红" {
			return videoColorExact
		}
		return videoColorWrong
	case "蓝", "蓝色", "blue":
		if want == "蓝" {
			return videoColorExact
		}
		return videoColorWrong
	}

	positive, negative := map[string]bool{}, map[string]bool{}
	previousDenial := false
	for _, clause := range strings.FieldsFunc(strings.ReplaceAll(answer, "而是", "，而是"), func(r rune) bool {
		return strings.ContainsRune("，,。.!！；;\r\n", r)
	}) {
		clause = strings.TrimSpace(clause)
		if videoColorHedge.MatchString(clause) {
			return videoColorUnclear
		}
		denial := videoColorNegation.FindStringSubmatch(clause)
		claim := videoColorConclusion.FindStringSubmatch(clause)
		if claim == nil && previousDenial {
			claim = videoColorCorrection.FindStringSubmatch(clause)
		}
		if claim != nil {
			positive[claim[1]] = true
		}
		if denial != nil {
			negative[denial[1]] = true
		}
		previousDenial = denial != nil
	}
	if len(positive) > 1 || positive["红"] && negative["红"] || positive["蓝"] && negative["蓝"] {
		return videoColorUnclear
	}
	if positive[want] {
		return videoColorVerbose
	}
	if len(positive) == 1 || negative[want] {
		return videoColorWrong
	}
	return videoColorUnclear
}
