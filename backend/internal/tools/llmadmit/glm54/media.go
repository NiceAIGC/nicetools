package glm54

import (
	"bytes"
	_ "embed"
	"encoding/base64"
	"fmt"
	stdimage "image"
	"image/color"
	"image/png"
	"strings"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

//go:embed media/order-red-blue-green.mp4
var orderVideo []byte

//go:embed media/clip-a.mp4
var singleVideo []byte

// Media exposes deterministic, non-sensitive fixtures to the llmadmit media router.
// IDs intentionally begin GLM-I/GLM-V and have no cross-model capability semantics.
func Media(name string) ([]byte, string, bool) {
	switch name {
	case "glm54-clip-a.mp4":
		return singleVideo, "video/mp4", true
	case "glm54-clip-b.mp4":
		return orderVideo, "video/mp4", true
	case "glm54-grid.png", "glm54-asset-a.png", "glm54-asset-b.png":
		im := stdimage.NewRGBA(stdimage.Rect(0, 0, 128, 64))
		for y := 0; y < 64; y++ {
			for x := 0; x < 128; x++ {
				red := x < 64
				if name == "glm54-asset-b.png" {
					red = !red
				}
				v := color.RGBA{0, 0, 255, 255}
				if red {
					v = color.RGBA{255, 0, 0, 255}
				}
				im.SetRGBA(x, y, v)
			}
		}
		var b bytes.Buffer
		_ = png.Encode(&b, im)
		return b.Bytes(), "image/png", true
	case "glm54-fixture.pdf":
		stream := "BT /F1 18 Tf 40 100 Td (GLM54 DOC ALPHA) Tj ET\n"
		objects := []string{"<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>", fmt.Sprintf("<< /Length %d >>\nstream\n%sendstream", len(stream), stream), "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"}
		var b bytes.Buffer
		b.WriteString("%PDF-1.4\n")
		offsets := []int{0}
		for i, o := range objects {
			offsets = append(offsets, b.Len())
			fmt.Fprintf(&b, "%d 0 obj\n%s\nendobj\n", i+1, o)
		}
		start := b.Len()
		fmt.Fprintf(&b, "xref\n0 6\n0000000000 65535 f \n")
		for _, o := range offsets[1:] {
			fmt.Fprintf(&b, "%010d 00000 n \n", o)
		}
		fmt.Fprintf(&b, "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", start)
		return b.Bytes(), "application/pdf", true
	default:
		return nil, "", false
	}
}

func mediaCases() []suite.Case {
	return []suite.Case{
		probe("GLM-I", "GLM54 图片 Base64 与 URL", suite.GroupFormat, "官方 image_url 两种传输形态合并验证", "分别 POST Base64 Data URL 与公网 MediaURL；同一张红左蓝右图，识别左右颜色", "Base64必须通过；配置URL时URL也必须通过；URL未配置为证据不足；任一失败失败", visionDoc, false, imageBoth),
		probe("GLM-I-MULTI", "GLM54 多图顺序理解", suite.GroupFormat, "多个image_url块位置与内容结合", "POST两张独立2×2棋盘媒体URL，先红蓝、再蓝红；要求按图序每图报告左右颜色", "两个URL都在真实请求，答序及颜色都精确；缺媒体地址inconclusive，拒绝或错序失败", visionDoc, false, multiImage),
		probe("GLM-V", "GLM54 视频内容与时序", suite.GroupFormat, "官方 video_url 内容与时序合并验证", "分别 POST 红色视频与红蓝绿时序视频，要求识别主色及时间顺序", "两段均真实请求且答案精确；缺URL为证据不足；拒绝/错答/错序失败", visionDoc, false, videoBoth),
		probe("GLM-F-URL", "GLM54 文件 file_url 格式", suite.GroupFormat, "vision官方示例 wire形态单独观察", "POST content=[{type:file_url,file_url:{url:MediaURL(glm54-fixture.pdf)}},{type:text,text:提取唯一短语}]", "真实请求并应抽取GLM54 DOC ALPHA；形态来自vision页，参数拒绝留证并待核实，不推断另一形态", visionDoc, false, func(c *suite.CaseCtx) suite.Outcome { return fileProbe(c, true) }),
		probe("GLM-F-CHAT", "GLM54 文件 file/file_url 格式", suite.GroupFormat, "Chat Completion API另一官方示例wire形态独立观察", "POST content=[{type:file,file:{file_url:MediaURL(glm54-fixture.pdf)}},{type:text,text:提取唯一短语}]", "真实请求并应抽取GLM54 DOC ALPHA；形态来自Z.ai chat-completion示例，独立记录不强制统一", "https://docs.z.ai/api-reference/llm/chat-completion.md", false, func(c *suite.CaseCtx) suite.Outcome { return fileProbe(c, false) }),
	}
}
func imageBoth(c *suite.CaseCtx) suite.Outcome {
	base64Outcome := image(c, true)
	urlOutcome := image(c, false)
	evidence := append([]suite.Evidence{}, base64Outcome.Evidence...)
	evidence = append(evidence, urlOutcome.Evidence...)
	if base64Outcome.Status != suite.StatusPassed {
		return fail("Base64："+base64Outcome.Summary, evidence...)
	}
	switch urlOutcome.Status {
	case suite.StatusPassed:
		return pass("Base64 与 URL 图像语义均正确", evidence...)
	case suite.StatusSkipped:
		return insufficient("Base64 通过；URL 媒体未配置，语义未验证："+urlOutcome.Summary, evidence...)
	default:
		return fail("URL："+urlOutcome.Summary, evidence...)
	}
}
func image(c *suite.CaseCtx, base64Mode bool) suite.Outcome {
	text := "识别图像中左右色块的颜色。按 COLOR-LEFT COLOR-RIGHT 格式用英文颜色名回答，不要其它字符。"
	url := "https://media.example.invalid/glm54-grid.png"
	if c.MediaURL != nil {
		if u := c.MediaURL("glm54-grid.png"); u != "" {
			url = u
		}
	}
	if base64Mode {
		data, _, _ := Media("glm54-grid.png")
		url = "data:image/png;base64," + base64.StdEncoding.EncodeToString(data)
	}
	b := request(text)
	b["messages"] = []any{map[string]any{"role": "user", "content": []any{map[string]any{"type": "image_url", "image_url": map[string]any{"url": url}}, map[string]any{"type": "text", "text": text}}}}
	e := invoke(c, b, suite.TimeoutNormal)
	if base64Mode {
		if err := leftRightColors(e); err != nil {
			return fail(err.Error(), e)
		}
		return pass("Base64图像语义正确", e)
	}
	if c.MediaURL == nil || c.MediaURL("glm54-grid.png") == "" {
		return insufficient("公开媒体服务未配置；已向API发送协议请求，但URL为不可解析占位地址，语义未验证", e)
	}
	if err := leftRightColors(e); err != nil {
		return fail(err.Error(), e)
	}
	return pass("图片URL语义正确", e)
}
func leftRightColors(e suite.Evidence) error {
	if err := valid(e.Result, "stop"); err != nil {
		return err
	}
	switch strings.ToUpper(strings.Join(strings.Fields(e.Result.Content), " ")) {
	case "RED-LEFT BLUE-RIGHT", "RED BLUE":
		return nil
	default:
		return fmt.Errorf("正文 %q 未正确给出从左到右的红、蓝", e.Result.Content)
	}
}

func multiImage(c *suite.CaseCtx) suite.Outcome {
	first := "https://media.example.invalid/glm54-grid.png?order=red-blue"
	second := "https://media.example.invalid/glm54-grid.png?order=blue-red"
	configured := false
	if c.MediaURL != nil {
		a := c.MediaURL("glm54-asset-a.png")
		b := c.MediaURL("glm54-asset-b.png")
		if a != "" && b != "" {
			first, second, configured = a, b, true
		}
	}
	prompt := "分别识别两张图左右颜色。按 LEFT-RIGHT;LEFT-RIGHT 格式英文颜色名回答，第一张在分号前。"
	b := request(prompt)
	b["messages"] = []any{map[string]any{"role": "user", "content": []any{map[string]any{"type": "image_url", "image_url": map[string]any{"url": first}}, map[string]any{"type": "image_url", "image_url": map[string]any{"url": second}}, map[string]any{"type": "text", "text": prompt}}}}
	e := invoke(c, b, suite.TimeoutNormal)
	if !configured {
		return insufficient("未配置两份有差异的公开图像媒体；已发送协议请求，答案语义不可判定", e)
	}
	if err := exact(e, "RED-BLUE;BLUE-RED"); err != nil {
		return fail(err.Error(), e)
	}
	return pass("多图内容及顺序正确", e)
}
func videoBoth(c *suite.CaseCtx) suite.Outcome {
	contentOutcome := video(c)
	orderOutcome := videoOrder(c)
	evidence := append([]suite.Evidence{}, contentOutcome.Evidence...)
	evidence = append(evidence, orderOutcome.Evidence...)
	if contentOutcome.Status != suite.StatusPassed {
		return fail("视频内容："+contentOutcome.Summary, evidence...)
	}
	switch orderOutcome.Status {
	case suite.StatusPassed:
		return pass("视频内容与时序均正确", evidence...)
	case suite.StatusSkipped:
		return insufficient("内容识别通过；时序媒体未配置："+orderOutcome.Summary, evidence...)
	default:
		return fail("视频时序："+orderOutcome.Summary, evidence...)
	}
}
func video(c *suite.CaseCtx) suite.Outcome {
	u := "https://media.example.invalid/glm54-clip-a.mp4"
	available := false
	if c.MediaURL != nil {
		if v := c.MediaURL("glm54-clip-a.mp4"); v != "" {
			u = v
			available = true
		}
	}
	prompt := "指出视频画面中占主导的颜色，仅回答大写英文颜色名。"
	b := request(prompt)
	b["messages"] = []any{map[string]any{"role": "user", "content": []any{map[string]any{"type": "video_url", "video_url": map[string]any{"url": u}}, map[string]any{"type": "text", "text": prompt}}}}
	e := invoke(c, b, suite.TimeoutLarge)
	if !available {
		return insufficient("未配置可公开拉取的红色视频；已真实发送video_url请求但媒体语义无有效证据", e)
	}
	if err := exact(e, "RED"); err != nil {
		return fail(err.Error(), e)
	}
	return pass("官方video_url识别正确", e)
}
func videoOrder(c *suite.CaseCtx) suite.Outcome {
	u := "https://media.example.invalid/order-red-blue-green.mp4"
	available := false
	if c.MediaURL != nil {
		if v := c.MediaURL("glm54-clip-b.mp4"); v != "" {
			u = v
			available = true
		}
	}
	prompt := "视频颜色变化顺序是什么？按时间先后用大写英文颜色名和逗号分隔回答，不要其它字符。"
	b := request(prompt)
	b["messages"] = []any{map[string]any{"role": "user", "content": []any{map[string]any{"type": "video_url", "video_url": map[string]any{"url": u}}, map[string]any{"type": "text", "text": prompt}}}}
	e := invoke(c, b, suite.TimeoutLarge)
	if !available {
		return insufficient("未配置时序视频；协议请求已发，语义证据不足", e)
	}
	if err := valid(e.Result, "stop"); err != nil {
		return fail(err.Error(), e)
	}
	got := strings.ToUpper(strings.TrimSpace(e.Result.Content))
	got = strings.Trim(got, "。.;；")
	got = strings.ReplaceAll(got, " ", "")
	if got != "RED,BLUE,GREEN" {
		return fail(fmt.Sprintf("正文 %q 未按时间顺序给出红、蓝、绿", e.Result.Content), e)
	}
	return pass("视频色彩时序正确", e)
}
func fileProbe(c *suite.CaseCtx, vision bool) suite.Outcome {
	u := "https://media.example.invalid/glm54-fixture.pdf"
	available := false
	if c.MediaURL != nil {
		if v := c.MediaURL("glm54-fixture.pdf"); v != "" {
			u = v
			available = true
		}
	}
	text := "只提取文档中的唯一大写短语，原样回答。"
	part := any(map[string]any{"type": "file", "file": map[string]any{"file_url": u}})
	if vision {
		part = map[string]any{"type": "file_url", "file_url": map[string]any{"url": u}}
	}
	b := request(text)
	b["messages"] = []any{map[string]any{"role": "user", "content": []any{part, map[string]any{"type": "text", "text": text}}}}
	e := invoke(c, b, suite.TimeoutLarge)
	if !available {
		return insufficient("未提供可公开拉取PDF；请求协议已发送，语义证据不足", e)
	}
	if e.Result.HTTPStatus == 400 || e.Result.HTTPStatus == 422 {
		return insufficient(fmt.Sprintf("当前文件请求形态被拒绝（HTTP %d）；两个官方示例形态不同，请结合另一形态结果核实", e.Result.HTTPStatus), e)
	}
	if err := exact(e, "GLM54 DOC ALPHA"); err != nil {
		return fail(err.Error(), e)
	}
	return pass("文件形态及文档语义通过", e)
}
