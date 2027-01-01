package config

import (
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"
)

type Config struct {
	Port                                                                       string
	DBPath, StaticDir, CatalogPath, AdminUsername, AdminPassword, PublicOrigin string
	KimiOfficialAPIKey                                                         string
	KimiOfficialKeyEncryption                                                  string
	QWeatherAPIHost                                                            string
	QWeatherAPIKey                                                             string
	QWeatherKeyID                                                              string
	QWeatherProjectID                                                          string
	QWeatherDeveloperID                                                        string
	QWeatherPrivateKeyFile                                                     string
	QWeatherMonthlyLimit                                                       int
	CookieSecure                                                               bool
	// Standby：蓝绿并行部署时新实例以待命模式启动（不做重启恢复、不消费队列）。
	Standby bool
	// SlotID：蓝绿槽位标识（NICETOOLS_SLOT_ID，建议=发布槽位名）。
	// 晋升状态按槽位持久化在 DB：晋升后容器重启不再回到待命。
	SlotID string
}

func Load() (Config, error) {
	c := Config{
		Port: value("PORT", "8080"), DBPath: value("DB_PATH", "./data/nicetools.db"),
		StaticDir: value("STATIC_DIR", "../dist"), CatalogPath: value("TOOL_CATALOG", "../src/tools/catalog.json"),
		AdminUsername: value("ADMIN_USERNAME", "admin"), AdminPassword: os.Getenv("ADMIN_PASSWORD"),
		PublicOrigin:              os.Getenv("PUBLIC_ORIGIN"),
		KimiOfficialAPIKey:        strings.TrimSpace(os.Getenv("KIMI_OFFICIAL_API_KEY")),
		KimiOfficialKeyEncryption: strings.TrimSpace(os.Getenv("KIMI_OFFICIAL_KEY_ENCRYPTION")),
		QWeatherAPIHost:           strings.TrimSpace(os.Getenv("QW_API_HOST")),
		QWeatherAPIKey:            strings.TrimSpace(os.Getenv("QW_API_KEY")),
		QWeatherKeyID:             strings.TrimSpace(os.Getenv("QW_KEY_ID")),
		QWeatherProjectID:         strings.TrimSpace(os.Getenv("QW_PROJECT_ID")),
		QWeatherDeveloperID:       strings.TrimSpace(os.Getenv("QW_DEVELOPER_ID")),
		QWeatherPrivateKeyFile:    strings.TrimSpace(os.Getenv("QW_PRIVATE_KEY_FILE")),
		QWeatherMonthlyLimit:      45000,
	}
	if raw := strings.TrimSpace(os.Getenv("QW_MONTHLY_LIMIT")); raw != "" {
		limit, err := strconv.Atoi(raw)
		if err != nil || limit < 1 {
			return c, fmt.Errorf("QW_MONTHLY_LIMIT must be a positive integer")
		}
		c.QWeatherMonthlyLimit = limit
	}
	port, err := strconv.Atoi(c.Port)
	if err != nil || port < 1 || port > 65535 {
		return c, fmt.Errorf("PORT must be 1..65535")
	}
	if raw := os.Getenv("COOKIE_SECURE"); raw != "" {
		c.CookieSecure, err = strconv.ParseBool(raw)
		if err != nil {
			return c, fmt.Errorf("COOKIE_SECURE must be true or false")
		}
	}
	if raw := os.Getenv("NICETOOLS_STANDBY"); raw != "" {
		c.Standby, err = strconv.ParseBool(raw)
		if err != nil {
			return c, fmt.Errorf("NICETOOLS_STANDBY must be true or false")
		}
	}
	if v := strings.TrimSpace(os.Getenv("NICETOOLS_SLOT_ID")); v != "" {
		c.SlotID = v
	}
	if c.PublicOrigin != "" {
		u, err := url.Parse(c.PublicOrigin)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
			return c, fmt.Errorf("PUBLIC_ORIGIN must be an http(s) origin")
		}
		c.PublicOrigin = strings.TrimSuffix(c.PublicOrigin, "/")
		if u.Scheme == "https" && !c.CookieSecure {
			return c, fmt.Errorf("HTTPS PUBLIC_ORIGIN requires COOKIE_SECURE=true")
		}
	}
	return c, nil
}

func value(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
