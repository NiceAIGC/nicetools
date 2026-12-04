package llmadmit

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"nicetools/backend/internal/module"
	"nicetools/backend/internal/service"
)

type officialProfileInput struct {
	Provider string `json:"provider"`
	BaseURL  string `json:"base_url"`
	Model    string `json:"model"`
	Key      string `json:"key"`
}

func (p *officialProfileInput) validate() error {
	p.Provider = strings.TrimSpace(p.Provider)
	p.Model = strings.TrimSpace(p.Model)
	p.BaseURL = strings.TrimRight(strings.TrimSpace(p.BaseURL), "/")
	p.BaseURL = strings.TrimSuffix(p.BaseURL, "/chat/completions")
	u, err := url.Parse(p.BaseURL)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil ||
		u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || len(p.BaseURL) > 1000 {
		return errors.New("请输入公网 HTTPS Base URL，地址中不能包含凭据、查询参数或片段")
	}
	if p.Provider == "" || len(p.Provider) > 80 || p.Model == "" || len(p.Model) > 128 {
		return errors.New("请输入服务商和模型名称")
	}
	if key := strings.TrimSpace(p.Key); key != "" &&
		(strings.Contains(p.BaseURL, key) || strings.Contains(p.Model, key) || strings.Contains(p.Provider, key)) {
		return errors.New("API Key 只能填写在密钥字段")
	}
	return nil
}

var reservedOfficialNetworks = []netip.Prefix{
	netip.MustParsePrefix("100.64.0.0/10"), netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"), netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("64:ff9b::/96"), netip.MustParsePrefix("64:ff9b:1::/48"),
	netip.MustParsePrefix("2002::/16"), netip.MustParsePrefix("2001::/32"),
}

func publicOfficialAddress(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() {
		return false
	}
	for _, network := range reservedOfficialNetworks {
		if network.Contains(ip) {
			return false
		}
	}
	return true
}

func officialProfileDial(ctx context.Context, network, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, err
	}
	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil {
		return nil, err
	}
	dialer := net.Dialer{Timeout: 8 * time.Second}
	for _, ip := range ips {
		if !publicOfficialAddress(ip) {
			continue
		}
		conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
		if err == nil {
			return conn, nil
		}
	}
	return nil, errors.New("official endpoint has no reachable public address")
}

func (m *Module) testOfficialProfile(c *gin.Context) {
	if module.CurrentUser(c) == nil {
		module.Fail(c, service.Problem(403, "请登录后测试连接"))
		return
	}
	var p officialProfileInput
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 4096)
	if c.ShouldBindJSON(&p) != nil || p.validate() != nil {
		module.Fail(c, service.Problem(400, "请填写有效的服务商、公网 HTTPS 地址和模型名称"))
		return
	}
	key := strings.TrimSpace(p.Key)
	if key == "" || len(key) > 256 || strings.ContainsAny(key, " \t\r\n") {
		module.Fail(c, service.Problem(400, "测试连接需要输入本次使用的 API Key"))
		return
	}
	body, _ := json.Marshal(map[string]any{"model": p.Model, "max_tokens": 32,
		"messages": []map[string]string{{"role": "user", "content": "Reply OK."}}})
	req, err := http.NewRequestWithContext(c.Request.Context(), http.MethodPost, p.BaseURL+"/chat/completions", bytes.NewReader(body))
	if err != nil {
		module.Fail(c, service.Problem(400, "Base URL 无效"))
		return
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+key)
	transport := &http.Transport{DialContext: officialProfileDial}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, Timeout: 25 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		module.Fail(c, service.Problem(502, "官方端点连接失败或超时"))
		return
	}
	defer resp.Body.Close()
	var envelope struct {
		Choices []json.RawMessage `json:"choices"`
		Error   json.RawMessage   `json:"error"`
	}
	ok := resp.StatusCode == 200 && json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&envelope) == nil &&
		len(envelope.Choices) > 0 && (len(envelope.Error) == 0 || string(envelope.Error) == "null")
	c.Header("Cache-Control", "no-store")
	c.JSON(200, gin.H{"ok": ok, "http_status": resp.StatusCode})
}
