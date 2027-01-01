package weather

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"

	"nicetools/backend/internal/module"
	"nicetools/backend/internal/service"
)

const (
	cacheCurrent  = 10 * time.Minute
	cacheHourly   = 30 * time.Minute
	cacheDaily    = 60 * time.Minute
	cacheAir      = 30 * time.Minute
	cacheWarning  = 5 * time.Minute
	cacheGeo      = 24 * time.Hour
	cacheIndices  = 2 * time.Hour
	cacheMinutely = 5 * time.Minute
)

func (m *Module) fetchCached(ctx context.Context, key string, ttl time.Duration, loader func(context.Context) ([]byte, error)) ([]byte, error) {
	return m.cache.getOrLoad(key, ttl, func() ([]byte, error) {
		if err := m.quota.reserve(ctx, 1); err != nil {
			return nil, err
		}
		return loader(ctx)
	})
}

func (m *Module) failWeather(c *gin.Context, err error) {
	if err == nil {
		return
	}
	var upstream *upstreamError
	switch {
	case errors.Is(err, errQuotaExceeded):
		module.Fail(c, service.Problem(503, "本月天气服务额度已用完，请稍后再试"))
	case errors.As(err, &upstream):
		switch upstream.Status {
		case 400, 404:
			module.Fail(c, service.Problem(400, "天气查询参数无效或暂不支持该地区"))
		case 429:
			module.Fail(c, service.Problem(429, "天气服务请求过于频繁，请稍后再试"))
		case 401, 402, 403:
			log.Printf("weather: 上游认证或额度异常: %v", upstream)
			module.Fail(c, service.Problem(503, "天气服务配置或额度异常，请联系管理员"))
		default:
			log.Printf("weather: 上游请求失败: %v", upstream)
			module.Fail(c, service.Problem(503, "天气服务暂时不可用，请稍后再试"))
		}
	case errors.Is(err, context.DeadlineExceeded):
		module.Fail(c, service.Problem(504, "天气服务响应超时，请稍后再试"))
	default:
		log.Printf("weather: 请求失败: %v", err)
		module.Fail(c, service.Problem(503, "天气服务暂时不可用，请稍后再试"))
	}
}

func parseCoords(c *gin.Context) (string, string, error) {
	lat, err := strconv.ParseFloat(strings.TrimSpace(c.Query("lat")), 64)
	if err != nil || math.IsNaN(lat) || math.IsInf(lat, 0) || lat < -90 || lat > 90 {
		return "", "", service.Problem(400, "纬度参数无效")
	}
	lon, err := strconv.ParseFloat(strings.TrimSpace(c.Query("lon")), 64)
	if err != nil || math.IsNaN(lon) || math.IsInf(lon, 0) || lon < -180 || lon > 180 {
		return "", "", service.Problem(400, "经度参数无效")
	}
	lat = math.Round(lat*100) / 100
	lon = math.Round(lon*100) / 100
	return fmt.Sprintf("%.2f", lat), fmt.Sprintf("%.2f", lon), nil
}

func (m *Module) overview(c *gin.Context) {
	lat, lon, err := parseCoords(c)
	if err != nil {
		module.Fail(c, err)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
	defer cancel()

	var (
		currentResp  qwCurrentResp
		hourlyResp   qwHourlyResp
		dailyResp    qwDailyResp
		airResp      qwAirResp
		warningsResp qwWarningResp
		wg           sync.WaitGroup
	)
	errs := make(chan error, 5)
	fetch := func(name, key string, ttl time.Duration, loader func(context.Context) ([]byte, error), out any) {
		defer wg.Done()
		raw, err := m.fetchCached(ctx, key, ttl, loader)
		if err != nil {
			errs <- err
			return
		}
		if err := json.Unmarshal(raw, out); err != nil {
			errs <- fmt.Errorf("解析%s失败: %w", name, err)
		}
	}
	wg.Add(5)
	go fetch("实时天气", "v1:current:"+lat+":"+lon, cacheCurrent, func(ctx context.Context) ([]byte, error) {
		return m.client.current(ctx, lat, lon)
	}, &currentResp)
	go fetch("逐小时预报", "v1:hourly:"+lat+":"+lon, cacheHourly, func(ctx context.Context) ([]byte, error) {
		return m.client.hourly(ctx, lat, lon)
	}, &hourlyResp)
	go fetch("每日预报", "v1:daily:"+lat+":"+lon, cacheDaily, func(ctx context.Context) ([]byte, error) {
		return m.client.daily(ctx, lat, lon)
	}, &dailyResp)
	go fetch("空气质量", "v1:air:"+lat+":"+lon, cacheAir, func(ctx context.Context) ([]byte, error) {
		return m.client.air(ctx, lat, lon)
	}, &airResp)
	go fetch("天气预警", "v1:warning:"+lat+":"+lon, cacheWarning, func(ctx context.Context) ([]byte, error) {
		return m.client.warnings(ctx, lat, lon)
	}, &warningsResp)
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			m.failWeather(c, err)
			return
		}
	}

	out := OverviewDTO{
		Current:  normalizeCurrent(currentResp),
		Hourly:   normalizeHourly(hourlyResp),
		Daily:    normalizeDaily(dailyResp),
		Air:      normalizeAir(airResp),
		Warnings: normalizeWarnings(warningsResp),
		Attributions: collectAttributions(
			currentResp.Metadata.Attributions,
			hourlyResp.Metadata.Attributions,
			dailyResp.Metadata.Attributions,
			airResp.Metadata.Attributions,
			warningsResp.Metadata.Attributions,
		),
		WarningAttributions: collectAttributions(warningsResp.Metadata.Attributions),
		UpdatedAt:           currentResp.ValidTime,
		ServerTime:          m.now().UTC().Format(time.RFC3339),
	}
	if out.UpdatedAt == "" {
		out.UpdatedAt = out.ServerTime
	}
	c.JSON(200, out)
}

func (m *Module) search(c *gin.Context) {
	q := strings.TrimSpace(c.Query("q"))
	if n := utf8.RuneCountInString(q); n == 0 || n > 40 {
		module.Fail(c, service.Problem(400, "请输入 1–40 个字符的城市名称"))
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
	defer cancel()
	key := "v1:geo:search:" + strings.ToLower(q)
	raw, err := m.fetchCached(ctx, key, cacheGeo, func(ctx context.Context) ([]byte, error) {
		return m.client.geoLookup(ctx, q, 10)
	})
	if err != nil {
		m.failWeather(c, err)
		return
	}
	var resp qwGeoResp
	if err := json.Unmarshal(raw, &resp); err != nil {
		m.failWeather(c, fmt.Errorf("解析城市搜索失败: %w", err))
		return
	}
	items := make([]LocationDTO, 0, len(resp.Location))
	if resp.Code == "200" {
		for _, loc := range resp.Location {
			items = append(items, normalizeLocation(loc))
		}
	}
	c.JSON(200, gin.H{"items": items})
}

func (m *Module) resolve(c *gin.Context) {
	lat, lon, err := parseCoords(c)
	if err != nil {
		module.Fail(c, err)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
	defer cancel()
	key := "v1:geo:reverse:" + lat + ":" + lon
	raw, err := m.fetchCached(ctx, key, cacheGeo, func(ctx context.Context) ([]byte, error) {
		return m.client.geoLookup(ctx, lon+","+lat, 1)
	})
	if err != nil {
		m.failWeather(c, err)
		return
	}
	var resp qwGeoResp
	if err := json.Unmarshal(raw, &resp); err != nil {
		m.failWeather(c, fmt.Errorf("解析位置反查失败: %w", err))
		return
	}
	if len(resp.Location) == 0 {
		module.Fail(c, service.Problem(404, "未找到该位置对应的城市"))
		return
	}
	c.JSON(200, normalizeLocation(resp.Location[0]))
}

func (m *Module) minutely(c *gin.Context) {
	lat, lon, err := parseCoords(c)
	if err != nil {
		module.Fail(c, err)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
	defer cancel()
	key := "v1:minutely:" + lat + ":" + lon
	raw, err := m.fetchCached(ctx, key, cacheMinutely, func(ctx context.Context) ([]byte, error) {
		return m.client.minutely(ctx, lat, lon)
	})
	if err != nil {
		m.failWeather(c, err)
		return
	}
	var resp qwMinutelyResp
	if err := json.Unmarshal(raw, &resp); err != nil {
		m.failWeather(c, fmt.Errorf("解析分钟降水失败: %w", err))
		return
	}
	items := make([]MinutelyPoint, 0, len(resp.Minutely))
	for _, item := range resp.Minutely {
		v, _ := strconv.ParseFloat(strings.TrimSpace(item.Precip), 64)
		items = append(items, MinutelyPoint{Time: item.FxTime, Precip: v})
	}
	c.JSON(200, MinutelyDTO{Summary: resp.Summary, UpdateTime: resp.UpdateTime, Items: items})
}

func (m *Module) indices(c *gin.Context) {
	lat, lon, err := parseCoords(c)
	if err != nil {
		module.Fail(c, err)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
	defer cancel()
	key := "v1:indices:" + lat + ":" + lon
	raw, err := m.fetchCached(ctx, key, cacheIndices, func(ctx context.Context) ([]byte, error) {
		return m.client.indices(ctx, lat, lon)
	})
	if err != nil {
		m.failWeather(c, err)
		return
	}
	var resp qwIndicesResp
	if err := json.Unmarshal(raw, &resp); err != nil {
		m.failWeather(c, fmt.Errorf("解析生活指数失败: %w", err))
		return
	}
	items := make([]IndexDTO, 0, len(resp.Daily))
	for _, item := range resp.Daily {
		items = append(items, IndexDTO{
			Date: item.Date, Type: item.Type, Name: item.Name,
			Level: item.Level, Category: item.Category, Text: item.Text,
		})
	}
	c.JSON(200, gin.H{"items": items, "updatedAt": resp.UpdateTime})
}

func normalizeLocation(loc qwGeoLocation) LocationDTO {
	lat, _ := strconv.ParseFloat(loc.Lat, 64)
	lon, _ := strconv.ParseFloat(loc.Lon, 64)
	return LocationDTO{
		ID: loc.ID, Name: loc.Name, Adm1: loc.Adm1, Adm2: loc.Adm2,
		Country: loc.Country, Lat: lat, Lon: lon, Tz: loc.Tz,
		UtcOffset: loc.UtcOffset, Rank: loc.Rank,
	}
}

func normalizeWind(w qwWind) WindDTO {
	return WindDTO{
		Degree: w.Direction.Degree, Compass: w.Direction.Compass,
		SpeedMs: w.Speed.Value, Scale: w.Scale,
	}
}

func clampPercent(v float64) float64 {
	if v < 0 {
		return 0
	}
	if v > 100 {
		return 100
	}
	return v
}

func normalizeCurrent(r qwCurrentResp) CurrentDTO {
	return CurrentDTO{
		Time:          r.ValidTime,
		ConditionCode: r.Condition.Code,
		ConditionText: r.Condition.Text,
		TempC:         r.Temperature.Value,
		FeelsLikeC:    r.FeelsLike.Value,
		Humidity:      clampPercent(r.Humidity * 100),
		Wind:          normalizeWind(r.Wind),
		GustMs:        r.WindGust.Value,
		PrecipMm:      r.Precipitation.Amount.Value,
		PrecipType:    r.Precipitation.Type,
		PressureHpa:   r.Pressure.Value,
		VisibilityM:   r.Visibility.Value,
		DewPointC:     r.DewPoint.Value,
		CloudCover:    clampPercent(r.CloudCover * 100),
		UVIndex:       r.UVIndex,
	}
}

func normalizeHourly(r qwHourlyResp) []HourlyDTO {
	out := make([]HourlyDTO, 0, len(r.Hours))
	for _, h := range r.Hours {
		out = append(out, HourlyDTO{
			Time:              h.ForecastTime,
			ConditionCode:     h.Condition.Code,
			ConditionText:     h.Condition.Text,
			TempC:             h.Temperature.Value,
			FeelsLikeC:        h.FeelsLike.Value,
			Humidity:          clampPercent(h.Humidity * 100),
			Wind:              normalizeWind(h.Wind),
			PrecipProbability: clampPercent(h.Precipitation.Probability * 100),
			PrecipMm:          h.Precipitation.Amount.Value,
			PrecipType:        h.Precipitation.Type,
			UVIndex:           h.UVIndex,
			CloudCover:        clampPercent(h.CloudCover * 100),
		})
	}
	return out
}

func normalizeDaily(r qwDailyResp) []DailyDTO {
	out := make([]DailyDTO, 0, len(r.Days))
	for _, d := range r.Days {
		date := d.ForecastStartTime
		if len(date) >= 10 {
			date = date[:10]
		}
		out = append(out, DailyDTO{
			Date:              date,
			StartTime:         d.ForecastStartTime,
			EndTime:           d.ForecastEndTime,
			ConditionCode:     d.Daytime.Condition.Code,
			ConditionText:     d.Daytime.Condition.Text,
			NightCode:         d.Nighttime.Condition.Code,
			NightText:         d.Nighttime.Condition.Text,
			TempMaxC:          d.TemperatureMax.Value,
			TempMinC:          d.TemperatureMin.Value,
			TempAvgC:          d.TemperatureAvg.Value,
			UVIndexMax:        d.UVIndexMax,
			Sunrise:           d.Astro.Sunrise,
			Sunset:            d.Astro.Sunset,
			PrecipProbability: clampPercent(d.Daytime.Precipitation.Probability * 100),
			PrecipMm:          d.Daytime.Precipitation.Amount.Value,
			PrecipType:        d.Daytime.Precipitation.Type,
			Wind:              normalizeWind(d.Daytime.Wind),
			Humidity:          clampPercent(d.Daytime.Humidity * 100),
			CloudCover:        clampPercent(d.Daytime.CloudCover * 100),
		})
	}
	return out
}

func pickAirIndex(indexes []qwAirIndex) (qwAirIndex, bool) {
	if len(indexes) == 0 {
		return qwAirIndex{}, false
	}
	for _, idx := range indexes {
		if idx.Code == "cn-mee" {
			return idx, true
		}
	}
	for _, idx := range indexes {
		if strings.Contains(strings.ToLower(idx.Code), "cn") || strings.Contains(strings.ToUpper(idx.Name), "CN") {
			return idx, true
		}
	}
	return indexes[0], true
}

func normalizeAir(r qwAirResp) *AirDTO {
	idx, ok := pickAirIndex(r.Indexes)
	if !ok {
		return nil
	}
	level, _ := strconv.Atoi(idx.Level)
	pollutants := make([]PollutantDTO, 0, len(r.Pollutants))
	for _, p := range r.Pollutants {
		aqi := 0.0
		for _, sub := range p.SubIndexes {
			if sub.Code == idx.Code {
				aqi = sub.AQI
				break
			}
		}
		if aqi == 0 && len(p.SubIndexes) > 0 {
			aqi = p.SubIndexes[0].AQI
		}
		pollutants = append(pollutants, PollutantDTO{
			Code: p.Code, Name: p.Name, FullName: p.FullName,
			Value: p.Concentration.Value, Unit: p.Concentration.Unit, AQI: aqi,
		})
	}
	alpha := idx.Color.Alpha
	if alpha <= 0 {
		alpha = 1
	}
	return &AirDTO{
		AQI:                  idx.AQI,
		IndexCode:            idx.Code,
		IndexName:            idx.Name,
		Level:                idx.Level,
		LevelNum:             level,
		Category:             idx.Category,
		PrimaryPollutant:     idx.PrimaryPollutant.Code,
		PrimaryPollutantName: idx.PrimaryPollutant.Name,
		Color: AirColorDTO{
			R: int(math.Round(idx.Color.Red)), G: int(math.Round(idx.Color.Green)),
			B: int(math.Round(idx.Color.Blue)), A: alpha,
		},
		HealthEffect:    idx.Health.Effect,
		HealthGeneral:   idx.Health.Advice.GeneralPopulation,
		HealthSensitive: idx.Health.Advice.SensitivePopulation,
		Pollutants:      pollutants,
	}
}

func normalizeWarnings(r qwWarningResp) []WarningDTO {
	out := make([]WarningDTO, 0, len(r.Alerts))
	for _, a := range r.Alerts {
		out = append(out, WarningDTO{
			ID:          a.ID,
			Sender:      a.SenderName,
			Issued:      a.IssuedTime,
			Event:       a.EventType.Name,
			Severity:    a.Severity,
			ColorCode:   a.Color.Code,
			Color:       AirColorDTO{R: a.Color.Red, G: a.Color.Green, B: a.Color.Blue, A: 1},
			Headline:    a.Headline,
			Description: a.Description,
			Instruction: a.Instruction,
			Effective:   a.EffectiveTime,
			Expire:      a.ExpireTime,
		})
	}
	return out
}

func collectAttributions(groups ...[]string) []string {
	seen := make(map[string]bool)
	out := make([]string, 0)
	for _, group := range groups {
		for _, item := range group {
			item = strings.TrimSpace(item)
			if item == "" || seen[item] {
				continue
			}
			seen[item] = true
			out = append(out, item)
		}
	}
	return out
}
