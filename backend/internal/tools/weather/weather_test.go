package weather

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func testDB(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "weather.db")), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	sqlDB.SetMaxOpenConns(1)
	if err := (&Module{}).Migrate(db); err != nil {
		t.Fatal(err)
	}
	return db
}

func fixtureServer(t *testing.T) *httptest.Server {
	t.Helper()
	writeJSON := func(w http.ResponseWriter, body string) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, body)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/weather/v1/current/", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, `{"metadata":{"attributions":["https://developer.qweather.com/attribution.html"]},"validTime":"2026-12-31T17:45+08:00","condition":{"text":"多云","code":"101"},"temperature":{"value":20.73,"unit":"°C"},"feelsLike":{"value":19.76,"unit":"°C"},"humidity":0.76,"wind":{"direction":{"degree":323,"compass":"nw"},"speed":{"value":4.33,"unit":"m/s"},"scale":3},"windGust":{"value":7.74},"precipitation":{"amount":{"value":0},"type":"none"},"pressure":{"value":1016.09},"visibility":{"value":21900},"dewPoint":{"value":16.35},"cloudCover":0.18,"uvIndex":0}`)
	})
	mux.HandleFunc("/weather/v1/hourly/", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, `{"metadata":{"attributions":["https://developer.qweather.com/attribution.html"]},"hours":[{"forecastTime":"2026-12-31T18:00+08:00","condition":{"text":"小雨","code":"305"},"temperature":{"value":17.93},"feelsLike":{"value":17.67},"humidity":0.94,"wind":{"direction":{"degree":106,"compass":"ese"},"speed":{"value":3.3},"scale":2},"precipitation":{"amount":{"value":0.2},"probability":0.3,"type":"rain"},"uvIndex":0,"cloudCover":0.12}]}`)
	})
	mux.HandleFunc("/weather/v1/daily/", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, `{"metadata":{"attributions":["https://developer.qweather.com/attribution.html"]},"days":[{"forecastStartTime":"2026-12-31T00:00+08:00","forecastEndTime":"2027-01-01T00:00+08:00","astro":{"sunrise":"2026-12-31T07:07+08:00","sunset":"2026-12-31T17:51+08:00"},"temperatureMax":{"value":23.1},"temperatureMin":{"value":15.57},"temperatureAvg":{"value":18.22},"uvIndexMax":5,"daytime":{"condition":{"text":"小雨","code":"305"},"wind":{"direction":{"degree":319,"compass":"nw"},"speed":{"value":1.68},"scale":2},"precipitation":{"amount":{"value":1.68},"probability":0.03,"type":"rain"},"humidity":0.8,"cloudCover":0.59},"nighttime":{"condition":{"text":"多云","code":"101"}}}]}`)
	})
	mux.HandleFunc("/airquality/v1/current/", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, `{"metadata":{"attributions":["https://developer.qweather.com/attribution.html"]},"indexes":[{"code":"cn-mee","name":"AQI (CN)","aqi":79,"level":"2","category":"良","color":{"red":255,"green":255,"blue":0,"alpha":1},"primaryPollutant":{"code":"pm10","name":"PM 10"},"health":{"effect":"影响说明","advice":{"generalPopulation":"一般人群","sensitivePopulation":"敏感人群"}}}],"pollutants":[{"code":"pm2p5","name":"PM 2.5","concentration":{"value":45,"unit":"μg/m³"},"subIndexes":[{"code":"cn-mee","aqi":71}]}]}`)
	})
	mux.HandleFunc("/weatheralert/v1/current/", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, `{"metadata":{"attributions":["国家预警信息发布中心","当前预警数据可能存在延迟或信息过时，以官方数据发布为准。"],"zeroResult":false},"alerts":[{"id":"1","senderName":"广州市气象台","issuedTime":"2026-12-31T09:01Z","eventType":{"name":"寒冷"},"severity":"moderate","color":{"code":"yellow","red":239,"green":193,"blue":0},"headline":"广州市气象台发布寒冷黄色预警","description":"预计气温下降","instruction":"注意保暖"}]}`)
	})
	mux.HandleFunc("/geo/v2/city/lookup", func(w http.ResponseWriter, r *http.Request) {
		if strings.TrimSpace(r.URL.Query().Get("location")) == "不存在" {
			writeJSON(w, `{"code":"204"}`)
			return
		}
		writeJSON(w, `{"code":"200","location":[{"name":"广州","id":"101280101","lat":"23.12518","lon":"113.28064","adm1":"广东省","adm2":"广州","country":"中国","tz":"Asia/Shanghai","utcOffset":"+08:00","rank":"11"}]}`)
	})
	mux.HandleFunc("/v7/indices/1d", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, `{"code":"200","updateTime":"2026-12-31T17:45+08:00","daily":[{"date":"2026-12-31","type":"3","name":"穿衣指数","level":"4","category":"较舒适","text":"建议薄外套"}]}`)
	})
	mux.HandleFunc("/v7/minutely/5m", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, `{"code":"200","summary":"未来两小时无降水","updateTime":"2026-12-31T17:45+08:00","minutely":[{"fxTime":"2026-12-31T17:45+08:00","precip":"0.00"},{"fxTime":"2026-12-31T17:50+08:00","precip":"0.12"}]}`)
	})
	return httptest.NewServer(mux)
}

func testRouter(t *testing.T, db *gorm.DB, opts Options) *gin.Engine {
	t.Helper()
	gin.SetMode(gin.TestMode)
	m := New()
	m.setup(db, opts, func() time.Time { return time.Date(2026, 12, 31, 10, 0, 0, 0, time.UTC) })
	r := gin.New()
	m.mount(r.Group("/api/tools/weather"))
	return r
}

func doGet(r *gin.Engine, path string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, path, nil)
	req.RemoteAddr = "203.0.113.10:12345"
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func TestOverviewNormalizesQWeatherData(t *testing.T) {
	srv := fixtureServer(t)
	defer srv.Close()
	db := testDB(t)
	r := testRouter(t, db, Options{WeatherBase: srv.URL, GeoBase: srv.URL, GeoPath: "/geo/v2/city/lookup", APIKey: "test-key", MonthlyLimit: 100})

	w := doGet(r, "/api/tools/weather/overview?lat=23.125&lon=113.281")
	if w.Code != 200 {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	var out OverviewDTO
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out.Current.ConditionText != "多云" || out.Current.TempC != 20.73 || out.Current.Humidity != 76 {
		t.Fatalf("unexpected current: %+v", out.Current)
	}
	if len(out.Hourly) != 1 || out.Hourly[0].PrecipProbability != 30 {
		t.Fatalf("unexpected hourly: %+v", out.Hourly)
	}
	if len(out.Daily) != 1 || out.Daily[0].Date != "2026-12-31" || out.Daily[0].PrecipProbability != 3 {
		t.Fatalf("unexpected daily: %+v", out.Daily)
	}
	if out.Air == nil || out.Air.AQI != 79 || out.Air.IndexCode != "cn-mee" || out.Air.Pollutants[0].AQI != 71 {
		t.Fatalf("unexpected air: %+v", out.Air)
	}
	if len(out.Warnings) != 1 || out.Warnings[0].ColorCode != "yellow" {
		t.Fatalf("unexpected warnings: %+v", out.Warnings)
	}
	if len(out.Attributions) < 2 || len(out.WarningAttributions) != 2 {
		t.Fatalf("unexpected attributions: %#v / %#v", out.Attributions, out.WarningAttributions)
	}

	var rows []usageRow
	if err := db.Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0].Calls != 5 {
		t.Fatalf("expected 5 upstream calls, got %+v", rows)
	}
	// Cached second request must not spend more quota.
	w2 := doGet(r, "/api/tools/weather/overview?lat=23.13&lon=113.28")
	if w2.Code != 200 {
		t.Fatalf("second status=%d", w2.Code)
	}
	var again []usageRow
	_ = db.Find(&again).Error
	if len(again) != 1 || again[0].Calls != 5 {
		t.Fatalf("cache miss spent quota: %+v", again)
	}
}

func TestSearchResolveAndOptionalEndpoints(t *testing.T) {
	srv := fixtureServer(t)
	defer srv.Close()
	db := testDB(t)
	r := testRouter(t, db, Options{WeatherBase: srv.URL, GeoBase: srv.URL, GeoPath: "/geo/v2/city/lookup", APIKey: "test-key", MonthlyLimit: 100})

	for _, path := range []string{
		"/api/tools/weather/search?q=" + "广州",
		"/api/tools/weather/resolve?lat=23.13&lon=113.28",
		"/api/tools/weather/indices?lat=23.13&lon=113.28",
		"/api/tools/weather/minutely?lat=23.13&lon=113.28",
	} {
		w := doGet(r, path)
		if w.Code != 200 {
			t.Fatalf("%s status=%d body=%s", path, w.Code, w.Body.String())
		}
	}
	var minutely MinutelyDTO
	var minW *httptest.ResponseRecorder
	for _, path := range []string{"/api/tools/weather/minutely?lat=23.13&lon=113.28"} {
		minW = doGet(r, path)
	}
	_ = json.Unmarshal(minW.Body.Bytes(), &minutely)
	if len(minutely.Items) != 2 || minutely.Items[1].Precip != 0.12 {
		t.Fatalf("unexpected minutely: %+v", minutely)
	}
	w := doGet(r, "/api/tools/weather/search?q=%E4%B8%8D%E5%AD%98%E5%9C%A8")
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"items":[]`) {
		t.Fatalf("empty search: %d %s", w.Code, w.Body.String())
	}
}

func TestInvalidCoordinatesAndMissingConfig(t *testing.T) {
	srv := fixtureServer(t)
	defer srv.Close()
	db := testDB(t)
	r := testRouter(t, db, Options{WeatherBase: srv.URL, GeoBase: srv.URL, APIKey: "k"})
	if w := doGet(r, "/api/tools/weather/overview?lat=95&lon=113.28"); w.Code != 400 {
		t.Fatalf("expected 400, got %d", w.Code)
	}
	r2 := testRouter(t, db, Options{})
	if w := doGet(r2, "/api/tools/weather/overview?lat=23.13&lon=113.28"); w.Code != 503 {
		t.Fatalf("expected 503 without credentials, got %d", w.Code)
	}
}

func TestQuotaGuardReserve(t *testing.T) {
	db := testDB(t)
	now := func() time.Time { return time.Date(2026, 12, 31, 10, 0, 0, 0, time.UTC) }
	q := &quotaGuard{db: db, monthly: 2, now: now}
	ctx := context.Background()
	if err := q.reserve(ctx, 2); err != nil {
		t.Fatal(err)
	}
	if err := q.reserve(ctx, 1); !errors.Is(err, errQuotaExceeded) {
		t.Fatalf("expected quota error, got %v", err)
	}
}

func TestJWTTokenAndSignature(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "key.pem")
	if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}), 0600); err != nil {
		t.Fatal(err)
	}
	signer, err := newJWTSigner("KID123", "QDEV123", "PROJ123", path)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 31, 10, 0, 0, 0, time.UTC)
	token, err := signer.Token(now)
	if err != nil {
		t.Fatal(err)
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		t.Fatalf("invalid jwt: %s", token)
	}
	rawSig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		t.Fatal(err)
	}
	if !ed25519.Verify(pub, []byte(parts[0]+"."+parts[1]), rawSig) {
		t.Fatal("signature did not verify")
	}
	var header map[string]any
	rawHeader, _ := base64.RawURLEncoding.DecodeString(parts[0])
	_ = json.Unmarshal(rawHeader, &header)
	if header["alg"] != "EdDSA" || header["kid"] != "KID123" {
		t.Fatalf("unexpected header: %#v", header)
	}
	var payload map[string]any
	rawPayload, _ := base64.RawURLEncoding.DecodeString(parts[1])
	_ = json.Unmarshal(rawPayload, &payload)
	if payload["iss"] != "QDEV123" || payload["sub"] != "PROJ123" {
		t.Fatalf("unexpected payload: %#v", payload)
	}
	again, _ := signer.Token(now.Add(time.Minute))
	if again != token {
		t.Fatal("expected cached token")
	}
}

func TestResponseCacheMergesConcurrentLoads(t *testing.T) {
	cache := newResponseCache(8)
	var calls atomic.Int32
	var wg sync.WaitGroup
	for range 12 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := cache.getOrLoad("key", time.Minute, func() ([]byte, error) {
				calls.Add(1)
				time.Sleep(20 * time.Millisecond)
				return []byte(`{"ok":true}`), nil
			})
			if err != nil {
				t.Errorf("load: %v", err)
			}
		}()
	}
	wg.Wait()
	if calls.Load() != 1 {
		t.Fatalf("expected single load, got %d", calls.Load())
	}
}
