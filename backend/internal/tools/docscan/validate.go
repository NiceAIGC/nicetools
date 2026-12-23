package docscan

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	"image/png"
	"regexp"
	"strconv"
	"strings"
	"unicode"

	"nicetools/backend/internal/service"
)

const pngPrefix = "data:image/png;base64,"

var (
	hexColor  = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)
	pageRange = regexp.MustCompile(`^[0-9,，\s-]*$`)
)

// encoding/json 默认会截断过长数组、给缺少的坐标补零。每个点必须恰有三个数字。
func (p *point) UnmarshalJSON(data []byte) error {
	if bytes.Count(data, []byte(",")) != 2 || bytes.Contains(data, []byte("null")) {
		return errors.New("笔迹坐标格式无效")
	}
	return json.Unmarshal(data, (*[3]float64)(p))
}

func (g *graphic) validStrokes() bool {
	if len(g.Strokes) > 1024 {
		return false
	}
	total := 0
	for _, s := range g.Strokes {
		total += len(s.Points)
		if total > 65536 || len(s.Points) == 0 || s.Width <= 0 || s.Width > 128 || !hexColor.MatchString(s.Color) {
			return false
		}
		for _, p := range s.Points {
			if p[0] < 0 || p[0] > float64(g.Width) || p[1] < 0 || p[1] > float64(g.Height) || p[2] <= 0 || p[2] > 4 {
				return false
			}
		}
	}
	return true
}

// 只接收扁平的水印参数。图片只能来自同一素材的 graphic，不能引用其他素材、文件或 URL。
func validField(key string, value any) bool {
	s, isString := value.(string)
	n, isNumber := value.(float64)
	switch key {
	case "text", "custom":
		return isString && service.Bounded(s, 1024)
	case "range":
		return isString && service.Bounded(s, 1024) && pageRange.MatchString(s)
	case "font":
		return s == "sans" || s == "serif" || s == "kai" || s == "mono"
	case "color":
		return hexColor.MatchString(s)
	case "align":
		return s == "left" || s == "center" || s == "right"
	case "pattern":
		return s == "tile" || s == "single" || s == "count"
	case "stage":
		return s == "scan" || s == "color" || s == "after"
	case "scope":
		switch s {
		case "current", "first", "last", "all", "odd", "even", "file", "ends", "custom":
			return true
		}
	case "bold", "italic", "stagger":
		_, ok := value.(bool)
		return ok
	case "x", "y":
		return isNumber && n >= 0 && n <= 1
	case "width":
		return isNumber && n >= 1 && n <= 400
	case "opacity":
		return isNumber && n >= 1 && n <= 100
	case "angle":
		return isNumber && n >= -180 && n <= 180
	case "pt":
		return isNumber && n >= 6 && n <= 150
	case "leading":
		return isNumber && n >= 1 && n <= 3
	case "gapX", "gapY":
		return isNumber && n >= 1 && n <= 200
	case "count":
		return isNumber && n >= 1 && n <= 100 && n == float64(int(n))
	}
	return false
}

func (in *input) validate() error {
	in.Name = strings.TrimSpace(in.Name)
	in.Tags = strings.TrimSpace(in.Tags)
	if in.Name == "" || !service.Bounded(in.Name, 80) || strings.IndexFunc(in.Name, unicode.IsControl) >= 0 {
		return service.Problem(400, "素材名称须为 1–80 个字符")
	}
	if !service.Bounded(in.Tags, 160) || strings.IndexFunc(in.Tags, unicode.IsControl) >= 0 {
		return service.Problem(400, "标签须在 160 个字符以内")
	}
	switch in.Kind {
	case "signature", "stamp", "image":
		if in.Graphic == nil || in.Template != nil {
			return service.Problem(400, "请提供素材图片，不要附加模板")
		}
	case "template":
		text, _ := in.Template["text"].(string)
		if len(in.Template) == 0 || (strings.TrimSpace(text) == "" && in.Graphic == nil) {
			return service.Problem(400, "请提供包含文字或图片的水印模板")
		}
		for k, v := range in.Template {
			if !validField(k, v) {
				return service.Problem(400, "水印模板参数无效")
			}
		}
	default:
		return service.Problem(400, "素材类型无效")
	}
	if in.Graphic != nil && !in.Graphic.validStrokes() {
		return service.Problem(400, "手写笔迹格式或范围无效")
	}
	return nil
}

func oversized(limit int64) error {
	return service.Problem(413, "单个素材不能超过 "+strconv.FormatInt(limit, 10)+" 字节，请减小图片尺寸")
}

// 先限制像素数再解码。由像素重新生成 PNG，保留透明度，不保留上传文件的附加数据。
func (g *graphic) normalizePNG(limit int64) (int, image.Image, error) {
	s, ok := strings.CutPrefix(g.PNG, pngPrefix)
	if !ok || strings.ContainsAny(s, "\r\n") {
		return 0, nil, service.Problem(400, "仅支持 PNG 素材")
	}
	data, err := base64.StdEncoding.Strict().DecodeString(s)
	if err != nil {
		return 0, nil, service.Problem(400, "图片编码无效")
	}
	if int64(len(data)) > limit {
		return 0, nil, oversized(limit)
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width != g.Width || cfg.Height != g.Height || cfg.Width > 4096 || cfg.Height > 4096 || cfg.Width*cfg.Height > 4<<20 {
		return 0, nil, service.Problem(400, "PNG 尺寸无效，单边最多 4096 像素且总像素不超过 4194304")
	}
	r := bytes.NewReader(data)
	img, err := png.Decode(r)
	if err != nil || r.Len() != 0 {
		return 0, nil, service.Problem(400, "PNG 图片损坏或含有额外数据")
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		return 0, nil, err
	}
	if int64(buf.Len()) > limit {
		return 0, nil, oversized(limit)
	}
	g.PNG = pngPrefix + base64.StdEncoding.EncodeToString(buf.Bytes())
	return buf.Len(), img, nil
}
