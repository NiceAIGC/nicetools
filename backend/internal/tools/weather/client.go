package weather

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	defaultWeatherBase = "https://devapi.qweather.com"
	defaultGeoBase     = "https://geoapi.qweather.com"
	defaultGeoPath     = "/v2/city/lookup"
	customGeoPath      = "/geo/v2/city/lookup"
)

type Options struct {
	APIHost        string
	APIKey         string
	KeyID          string
	ProjectID      string
	DeveloperID    string
	PrivateKeyFile string
	MonthlyLimit   int
	// Test overrides; production leaves these empty and uses APIHost or the
	// legacy public hosts while they remain available.
	WeatherBase string
	GeoBase     string
	GeoPath     string
}

type upstreamError struct {
	Status int
	Code   string
	Detail string
}

func (e *upstreamError) Error() string {
	if e.Code != "" {
		return fmt.Sprintf("qweather status=%d code=%s", e.Status, e.Code)
	}
	return fmt.Sprintf("qweather status=%d", e.Status)
}

type qweatherClient struct {
	http    *http.Client
	weather string
	geo     string
	geoPath string
	apiKey  string
	signer  *jwtSigner
	now     func() time.Time
}

func newQWeatherClient(opts Options) (*qweatherClient, error) {
	weatherBase := strings.TrimRight(strings.TrimSpace(opts.WeatherBase), "/")
	geoBase := strings.TrimRight(strings.TrimSpace(opts.GeoBase), "/")
	geoPath := strings.TrimSpace(opts.GeoPath)
	customHost := false

	if weatherBase == "" {
		hostBase, err := normalizeAPIHost(opts.APIHost)
		if err != nil {
			return nil, err
		}
		if hostBase != "" {
			weatherBase = hostBase
			geoBase = hostBase
			geoPath = customGeoPath
			customHost = true
		} else {
			weatherBase = defaultWeatherBase
			geoBase = defaultGeoBase
			geoPath = defaultGeoPath
		}
	}
	if geoBase == "" {
		geoBase = weatherBase
	}
	if geoPath == "" {
		if customHost || weatherBase != defaultWeatherBase {
			geoPath = customGeoPath
		} else {
			geoPath = defaultGeoPath
		}
	}

	c := &qweatherClient{
		http:    &http.Client{Timeout: 12 * time.Second},
		weather: weatherBase,
		geo:     geoBase,
		geoPath: geoPath,
		apiKey:  strings.TrimSpace(opts.APIKey),
		now:     time.Now,
	}
	if opts.KeyID != "" || opts.DeveloperID != "" || opts.ProjectID != "" || opts.PrivateKeyFile != "" {
		signer, err := newJWTSigner(opts.KeyID, opts.DeveloperID, opts.ProjectID, opts.PrivateKeyFile)
		if err != nil {
			return nil, err
		}
		c.signer = signer
	}
	if c.signer == nil && c.apiKey == "" {
		return nil, errors.New("未配置 QW_API_KEY 或 QWeather JWT 凭据")
	}
	return c, nil
}

func normalizeAPIHost(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", nil
	}
	if strings.ContainsAny(raw, "/?#@") && !strings.Contains(raw, "://") {
		return "", errors.New("QW_API_HOST 只能是主机名")
	}
	host := raw
	if strings.Contains(raw, "://") {
		u, err := url.Parse(raw)
		if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
			return "", errors.New("QW_API_HOST 必须是 HTTPS 主机")
		}
		host = u.Host
	}
	if strings.ContainsAny(host, "/?#@:") {
		return "", errors.New("QW_API_HOST 格式无效")
	}
	host = strings.ToLower(host)
	if host != "api.qweather.com" && !strings.HasSuffix(host, ".qweatherapi.com") {
		return "", errors.New("QW_API_HOST 不是有效的和风天气 API Host")
	}
	return "https://" + host, nil
}

func (c *qweatherClient) get(ctx context.Context, base, path string, query url.Values, out any) ([]byte, error) {
	full := strings.TrimRight(base, "/") + path
	if len(query) > 0 {
		full += "?" + query.Encode()
	}
	body, status, err := c.request(ctx, full)
	if err != nil {
		return nil, err
	}
	if status == http.StatusUnauthorized && c.signer != nil {
		c.signer.Invalidate()
		body, status, err = c.request(ctx, full)
		if err != nil {
			return nil, err
		}
	}
	if status < 200 || status >= 300 {
		return nil, decodeUpstreamError(status, body)
	}
	if err := checkBodyCode(body); err != nil {
		return nil, err
	}
	if out != nil {
		if err := json.Unmarshal(body, out); err != nil {
			return nil, fmt.Errorf("解析天气响应失败: %w", err)
		}
	}
	return body, nil
}

func (c *qweatherClient) request(ctx context.Context, full string) ([]byte, int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, full, nil)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "NiceTools-Weather/1.0")
	if c.signer != nil {
		token, err := c.signer.Token(c.now())
		if err != nil {
			return nil, 0, err
		}
		req.Header.Set("Authorization", "Bearer "+token)
	} else {
		req.Header.Set("X-QW-Api-Key", c.apiKey)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return nil, resp.StatusCode, err
	}
	return body, resp.StatusCode, nil
}

func decodeUpstreamError(status int, body []byte) error {
	detail := ""
	var parsed struct {
		Error *struct {
			Title  string `json:"title"`
			Detail string `json:"detail"`
		} `json:"error"`
		Code string `json:"code"`
		Msg  string `json:"message"`
	}
	_ = json.Unmarshal(body, &parsed)
	if parsed.Error != nil {
		detail = parsed.Error.Detail
		if detail == "" {
			detail = parsed.Error.Title
		}
	}
	if parsed.Msg != "" {
		detail = parsed.Msg
	}
	code := parsed.Code
	if code == "" && parsed.Error != nil {
		code = fmt.Sprintf("%d", status)
	}
	return &upstreamError{Status: status, Code: code, Detail: detail}
}

func checkBodyCode(body []byte) error {
	var parsed struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil || parsed.Code == "" {
		return nil
	}
	if parsed.Code == "200" || parsed.Code == "204" {
		return nil
	}
	status := http.StatusBadGateway
	switch parsed.Code {
	case "400", "404":
		status = http.StatusBadRequest
	case "401", "403":
		status = http.StatusUnauthorized
	case "402":
		status = http.StatusPaymentRequired
	case "429":
		status = http.StatusTooManyRequests
	}
	return &upstreamError{Status: status, Code: parsed.Code}
}

func (c *qweatherClient) current(ctx context.Context, lat, lon string) ([]byte, error) {
	q := url.Values{"lang": {"zh"}, "localTime": {"true"}}
	return c.get(ctx, c.weather, fmt.Sprintf("/weather/v1/current/%s/%s", lat, lon), q, nil)
}

func (c *qweatherClient) hourly(ctx context.Context, lat, lon string) ([]byte, error) {
	q := url.Values{"lang": {"zh"}, "localTime": {"true"}, "hours": {"240"}}
	return c.get(ctx, c.weather, fmt.Sprintf("/weather/v1/hourly/%s/%s", lat, lon), q, nil)
}

func (c *qweatherClient) daily(ctx context.Context, lat, lon string) ([]byte, error) {
	q := url.Values{"lang": {"zh"}, "localTime": {"true"}, "days": {"15"}}
	return c.get(ctx, c.weather, fmt.Sprintf("/weather/v1/daily/%s/%s", lat, lon), q, nil)
}

func (c *qweatherClient) air(ctx context.Context, lat, lon string) ([]byte, error) {
	q := url.Values{"lang": {"zh"}}
	return c.get(ctx, c.weather, fmt.Sprintf("/airquality/v1/current/%s/%s", lat, lon), q, nil)
}

func (c *qweatherClient) warnings(ctx context.Context, lat, lon string) ([]byte, error) {
	q := url.Values{"lang": {"zh"}, "localTime": {"true"}}
	return c.get(ctx, c.weather, fmt.Sprintf("/weatheralert/v1/current/%s/%s", lat, lon), q, nil)
}

func (c *qweatherClient) geoLookup(ctx context.Context, location string, count int) ([]byte, error) {
	q := url.Values{"location": {location}, "lang": {"zh"}, "number": {fmt.Sprintf("%d", count)}}
	return c.get(ctx, c.geo, c.geoPath, q, nil)
}

func (c *qweatherClient) indices(ctx context.Context, lat, lon string) ([]byte, error) {
	q := url.Values{
		"type":     {"1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16"},
		"location": {lon + "," + lat},
		"lang":     {"zh"},
	}
	return c.get(ctx, c.weather, "/v7/indices/1d", q, nil)
}

func (c *qweatherClient) minutely(ctx context.Context, lat, lon string) ([]byte, error) {
	q := url.Values{"location": {lon + "," + lat}, "lang": {"zh"}}
	return c.get(ctx, c.weather, "/v7/minutely/5m", q, nil)
}
