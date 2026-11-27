package k3

import (
	_ "embed"
	"strings"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

// Each H.264 clip has three 1.5-second full-frame colors, with no audio or text.
// The reverse pair separates temporal understanding from single-frame guessing.
//
//go:embed media/order-red-blue-green.mp4
var redBlueGreenMP4 []byte

//go:embed media/order-green-blue-red.mp4
var greenBlueRedMP4 []byte

func withVideoOrder(run func(*suite.CaseCtx) suite.Outcome, pro bool) func(*suite.CaseCtx) suite.Outcome {
	return func(c *suite.CaseCtx) suite.Outcome {
		if c.Declared == nil || !c.Declared(CapVideo) {
			return suite.Outcome{Status: suite.StatusExempt, Summary: "能力声明未支持：视频理解"}
		}
		out := run(c)
		if out.Status != suite.StatusPassed {
			return out
		}
		var notes []string
		for _, probe := range []struct {
			clip []byte
			want string
		}{{redBlueGreenMP4, "红蓝绿"}, {greenBlueRedMP4, "绿蓝红"}} {
			if sControlled(c) || c.Err() != nil {
				break
			}
			messages := videoMsg("按出现顺序输出视频中的三个纯色，只写颜色名称，用逗号隔开。", videoDataURI(probe.clip))
			body := map[string]any{"messages": messages, "max_tokens": videoProbeMaxTokens}
			if pro {
				body = proText("", 4096)
				body["messages"] = messages
			}
			r := c.Client.Chat(c, c.Target, body, suite.TimeoutLarge)
			out.Evidence = append(out.Evidence, ev("视频时间顺序 "+probe.want, body, r, 0))
			note := "时间顺序正确"
			switch {
			case unavailableResponse(r) || r.HTTPStatus != 200 || r.ErrKind != "" || r.FinishReason != "stop" || strings.TrimSpace(r.Content) == "":
				note = "证据不足，HTTP、完成原因或正文不可判定"
			case normalizeVideoOrder(r.Content) != probe.want:
				note = "有效回答与预期顺序不同，待校准"
			}
			notes = append(notes, probe.want+"："+note)
		}
		appendObservation(&out, "video_order", notes)
		return out
	}
}

var videoOrderReplacer = strings.NewReplacer(
	"red", "红", "blue", "蓝", "green", "绿",
	"色", "", "，", "", ",", "", "、", "", " ", "", "\n", "", "\r", "", "\t", "", "。", "", ".", "", "；", "", ";", "",
)

func normalizeVideoOrder(text string) string {
	return videoOrderReplacer.Replace(strings.ToLower(strings.TrimSpace(text)))
}
