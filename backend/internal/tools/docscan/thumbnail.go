package docscan

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"

	"nicetools/backend/internal/module"
	"nicetools/backend/internal/service"
)

const thumbnailEdge = 96

// Average premultiplied pixels so fine strokes survive downsampling and transparent edges keep their color.
func thumbnailPNG(src image.Image) ([]byte, error) {
	bounds := src.Bounds()
	w, h := bounds.Dx(), bounds.Dy()
	outW, outH := w, h
	if edge := max(w, h); edge > thumbnailEdge {
		outW = max(1, (w*thumbnailEdge+edge/2)/edge)
		outH = max(1, (h*thumbnailEdge+edge/2)/edge)
	}
	dst := image.NewNRGBA(image.Rect(0, 0, outW, outH))
	read := func(x, y int) (uint32, uint32, uint32, uint32) {
		return src.At(x, y).RGBA()
	}
	if rgba, ok := src.(image.RGBA64Image); ok {
		read = func(x, y int) (uint32, uint32, uint32, uint32) {
			return rgba.RGBA64At(x, y).RGBA()
		}
	}
	for y := range outH {
		top, bottom := y*h/outH, (y+1)*h/outH
		for x := range outW {
			left, right := x*w/outW, (x+1)*w/outW
			var r, g, b, a uint64
			for sy := top; sy < bottom; sy++ {
				for sx := left; sx < right; sx++ {
					pr, pg, pb, pa := read(bounds.Min.X+sx, bounds.Min.Y+sy)
					r += uint64(pr)
					g += uint64(pg)
					b += uint64(pb)
					a += uint64(pa)
				}
			}
			if a > 0 {
				n := uint64((right - left) * (bottom - top))
				dst.SetNRGBA(x, y, color.NRGBA{
					R: uint8((r*255 + a/2) / a),
					G: uint8((g*255 + a/2) / a),
					B: uint8((b*255 + a/2) / a),
					A: uint8((a + n*257/2) / (n * 257)),
				})
			}
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, dst); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func (m *Module) thumbnail(c *gin.Context) {
	c.Header("Cross-Origin-Resource-Policy", "same-origin")
	id, ok := assetID(c)
	if !ok {
		return
	}
	var a asset
	db := owned(m.db.WithContext(c.Request.Context()), module.CurrentUser(c).ID, id)
	if err := db.Select("id", "user_id", "kind", "version", "size", "thumbnail").Take(&a).Error; err != nil {
		module.Fail(c, service.DBError(err))
		return
	}
	if version, present := c.GetQuery("version"); present && version != strconv.FormatUint(a.Version, 10) {
		module.Fail(c, conflict())
		return
	}
	var data []byte
	var err error
	if len(a.Thumbnail) >= 8 && binary.LittleEndian.Uint64(a.Thumbnail) == a.Version {
		data, err = m.vault.cipher.Open(nil, nil, a.Thumbnail[8:], a.aad("thumbnail"))
	} else {
		// Rows written by the previous version have no preview, or retain an older one after rollback.
		var legacy asset
		if err := owned(m.db.WithContext(c.Request.Context()), a.UserID, a.ID).
			Where("version = ?", a.Version).Select("content").Take(&legacy).Error; err != nil {
			module.Fail(c, service.DBError(err))
			return
		}
		a.Content = legacy.Content
		data, err = m.legacyThumbnail(&a)
	}
	if err != nil {
		module.Fail(c, err)
		return
	}
	if len(data) == 0 {
		c.Status(http.StatusNoContent)
		return
	}
	c.Data(http.StatusOK, "image/png", data)
}

func (m *Module) legacyThumbnail(a *asset) ([]byte, error) {
	var body struct {
		Graphic *struct{ PNG string `json:"png"` } `json:"graphic"`
	}
	if err := m.vault.decode(a.Content, a.aad("content"), &body); err != nil || body.Graphic == nil {
		return nil, err
	}
	encoded := strings.TrimPrefix(body.Graphic.PNG, pngPrefix)
	img, err := png.Decode(base64.NewDecoder(base64.StdEncoding, strings.NewReader(encoded)))
	if err != nil {
		return nil, err
	}
	return thumbnailPNG(img)
}
