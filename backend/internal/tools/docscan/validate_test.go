package docscan

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/png"
	"strings"
	"testing"
)

func TestRejectDocumentDataAndTemplateReferences(t *testing.T) {
	for key, value := range map[string]any{
		"id": 1, "user_id": 2, "graphic": map[string]any{"png": "data:image/png;base64,"},
		"url": "https://example.org/watermark.png", "pages": []int{1}, "file": "original.pdf",
		"font": "url(https://example.org)", "text": map[string]any{"id": 1}, "x": -0.1,
		"gapX": 0.0, "count": 1.5, "stage": "other", "bold": "true", "color": "url(file)",
	} {
		t.Run(key, func(t *testing.T) {
			in := watermark()
			in.Template[key] = value
			problem(t, in.validate(), 400)
		})
	}
	for _, raw := range []string{
		`{"name":"unknown","kind":"document"}`,
		`{"name":"empty","kind":"template","template":{}}`,
		`{"name":"blank","kind":"template","template":{"text":"  "}}`,
		`{"name":"missing","kind":"stamp"}`,
		`{"name":"mixed","kind":"image","graphic":{},"template":{"text":"x"}}`,
	} {
		var in input
		if err := json.Unmarshal([]byte(raw), &in); err != nil {
			t.Fatal(err)
		}
		problem(t, in.validate(), 400)
	}
	in := watermark()
	in.Name = strings.Repeat("名", 81)
	problem(t, in.validate(), 400)
	in.Name = "name"
	in.Tags = strings.Repeat("签", 161)
	problem(t, in.validate(), 400)
}

func TestRejectMalformedStrokeData(t *testing.T) {
	for _, raw := range []string{`[1,2]`, `[1,2,3,4]`, `[null,1,1]`, `[1,"2",1]`, `[1,1,1e500]`} {
		var p point
		if err := json.Unmarshal([]byte(raw), &p); err == nil {
			t.Fatalf("invalid point accepted: %s", raw)
		}
	}
	g := graphic{Width: 40, Height: 25}
	for _, s := range []stroke{
		{Color: "#aabbcc", Width: 1},
		{Color: "url(#ink)", Width: 1, Points: []point{{1, 2, 1}}},
		{Color: "#aabbcc", Width: -1, Points: []point{{1, 2, 1}}},
		{Color: "#aabbcc", Width: 1, Points: []point{{41, 2, 1}}},
		{Color: "#aabbcc", Width: 1, Points: []point{{1, -2, 1}}},
		{Color: "#aabbcc", Width: 1, Points: []point{{1, 2, 5}}},
	} {
		g.Strokes = []stroke{s}
		if g.validStrokes() {
			t.Fatalf("accepted invalid stroke: %+v", s)
		}
	}
}

func TestRejectMismatchedAndMalformedImages(t *testing.T) {
	var buf bytes.Buffer
	if err := png.Encode(&buf, image.NewNRGBA(image.Rect(0, 0, 4, 3))); err != nil {
		t.Fatal(err)
	}
	encode := func(data []byte) string { return pngPrefix + base64.StdEncoding.EncodeToString(data) }
	valid := encode(buf.Bytes())
	for name, g := range map[string]graphic{
		"external":  {Width: 4, Height: 3, PNG: "https://example.org/logo.png"},
		"spoofed":   {Width: 4, Height: 3, PNG: encode([]byte("<svg/>"))},
		"base64":    {Width: 4, Height: 3, PNG: pngPrefix + "not base64"},
		"size":      {Width: 3, Height: 4, PNG: valid},
		"truncated": {Width: 4, Height: 3, PNG: encode(buf.Bytes()[:buf.Len()-8])},
		"trailing":  {Width: 4, Height: 3, PNG: encode(append(buf.Bytes(), 'x'))},
	} {
		t.Run(name, func(t *testing.T) {
			_, _, err := g.normalizePNG(2 << 20)
			problem(t, err, 400)
		})
	}
	g := graphic{Width: 4, Height: 3, PNG: valid}
	_, _, err := g.normalizePNG(int64(buf.Len() - 1))
	problem(t, err, 413)
	buf.Reset()
	if err := png.Encode(&buf, image.NewAlpha(image.Rect(0, 0, 4097, 1))); err != nil {
		t.Fatal(err)
	}
	g = graphic{Width: 4097, Height: 1, PNG: encode(buf.Bytes())}
	_, _, err = g.normalizePNG(2 << 20)
	problem(t, err, 400)
}
