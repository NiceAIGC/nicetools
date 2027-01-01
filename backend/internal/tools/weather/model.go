package weather

// Upstream QWeather response/request structures. Only fields used by the
// normalized API are modeled; unknown fields are ignored by encoding/json.

type qwMetadata struct {
	Tag          string   `json:"tag"`
	Attributions []string `json:"attributions"`
	ZeroResult   bool     `json:"zeroResult"`
}

type qwCondition struct {
	Text string `json:"text"`
	Code string `json:"code"`
}

type qwValue struct {
	Value float64 `json:"value"`
	Unit  string  `json:"unit"`
}

type qwWind struct {
	Direction struct {
		Degree  int    `json:"degree"`
		Compass string `json:"compass"`
	} `json:"direction"`
	Speed qwValue `json:"speed"`
	Scale int     `json:"scale"`
}

type qwPrecipitation struct {
	Amount      qwValue `json:"amount"`
	Intensity   qwValue `json:"intensity"`
	Probability float64 `json:"probability"`
	Type        string  `json:"type"`
}

type qwCurrentResp struct {
	Metadata      qwMetadata      `json:"metadata"`
	ValidTime     string          `json:"validTime"`
	Condition     qwCondition     `json:"condition"`
	Temperature   qwValue         `json:"temperature"`
	FeelsLike     qwValue         `json:"feelsLike"`
	Humidity      float64         `json:"humidity"`
	Wind          qwWind          `json:"wind"`
	WindGust      qwValue         `json:"windGust"`
	Precipitation qwPrecipitation `json:"precipitation"`
	Pressure      qwValue         `json:"pressure"`
	Visibility    qwValue         `json:"visibility"`
	DewPoint      qwValue         `json:"dewPoint"`
	CloudCover    float64         `json:"cloudCover"`
	UVIndex       float64         `json:"uvIndex"`
}

type qwHour struct {
	ForecastTime  string          `json:"forecastTime"`
	Condition     qwCondition     `json:"condition"`
	Temperature   qwValue         `json:"temperature"`
	FeelsLike     qwValue         `json:"feelsLike"`
	Humidity      float64         `json:"humidity"`
	Wind          qwWind          `json:"wind"`
	WindGust      qwValue         `json:"windGust"`
	Precipitation qwPrecipitation `json:"precipitation"`
	Pressure      qwValue         `json:"pressure"`
	Visibility    qwValue         `json:"visibility"`
	DewPoint      qwValue         `json:"dewPoint"`
	CloudCover    float64         `json:"cloudCover"`
	UVIndex       float64         `json:"uvIndex"`
}

type qwHourlyResp struct {
	Metadata qwMetadata `json:"metadata"`
	Hours    []qwHour   `json:"hours"`
}

type qwAstro struct {
	Sunrise   string `json:"sunrise"`
	Sunset    string `json:"sunset"`
	MoonPhase string `json:"moonPhase"`
}

type qwDailyPart struct {
	ForecastStartTime string          `json:"forecastStartTime"`
	ForecastEndTime   string          `json:"forecastEndTime"`
	Condition         qwCondition     `json:"condition"`
	TemperatureMax    qwValue         `json:"temperatureMax"`
	TemperatureMin    qwValue         `json:"temperatureMin"`
	Wind              qwWind          `json:"wind"`
	WindGustMax       qwValue         `json:"windGustMax"`
	Precipitation     qwPrecipitation `json:"precipitation"`
	CloudCover        float64         `json:"cloudCover"`
	Humidity          float64         `json:"humidity"`
}

type qwDay struct {
	ForecastStartTime string      `json:"forecastStartTime"`
	ForecastEndTime   string      `json:"forecastEndTime"`
	Astro             qwAstro     `json:"astro"`
	TemperatureMax    qwValue     `json:"temperatureMax"`
	TemperatureMin    qwValue     `json:"temperatureMin"`
	TemperatureAvg    qwValue     `json:"temperatureAvg"`
	UVIndexMax        float64     `json:"uvIndexMax"`
	Daytime           qwDailyPart `json:"daytime"`
	Nighttime         qwDailyPart `json:"nighttime"`
}

type qwDailyResp struct {
	Metadata qwMetadata `json:"metadata"`
	Days     []qwDay    `json:"days"`
}

type qwAirColor struct {
	Red   float64 `json:"red"`
	Green float64 `json:"green"`
	Blue  float64 `json:"blue"`
	Alpha float64 `json:"alpha"`
}

type qwAirIndex struct {
	Code             string     `json:"code"`
	Name             string     `json:"name"`
	AQI              float64    `json:"aqi"`
	AQIDisplay       string     `json:"aqiDisplay"`
	Level            string     `json:"level"`
	Category         string     `json:"category"`
	Color            qwAirColor `json:"color"`
	PrimaryPollutant struct {
		Code     string `json:"code"`
		Name     string `json:"name"`
		FullName string `json:"fullName"`
	} `json:"primaryPollutant"`
	Health struct {
		Effect string `json:"effect"`
		Advice struct {
			GeneralPopulation   string `json:"generalPopulation"`
			SensitivePopulation string `json:"sensitivePopulation"`
		} `json:"advice"`
	} `json:"health"`
}

type qwPollutant struct {
	Code          string       `json:"code"`
	Name          string       `json:"name"`
	FullName      string       `json:"fullName"`
	Concentration qwValue      `json:"concentration"`
	SubIndexes    []qwSubIndex `json:"subIndexes"`
}

type qwSubIndex struct {
	Code       string  `json:"code"`
	AQI        float64 `json:"aqi"`
	AQIDisplay string  `json:"aqiDisplay"`
}

type qwAirResp struct {
	Metadata   qwMetadata    `json:"metadata"`
	Indexes    []qwAirIndex  `json:"indexes"`
	Pollutants []qwPollutant `json:"pollutants"`
}

type qwAlert struct {
	ID          string `json:"id"`
	SenderName  string `json:"senderName"`
	IssuedTime  string `json:"issuedTime"`
	MessageType struct {
		Code string `json:"code"`
	} `json:"messageType"`
	EventType struct {
		Name string `json:"name"`
		Code string `json:"code"`
	} `json:"eventType"`
	Severity string `json:"severity"`
	Color    struct {
		Code  string `json:"code"`
		Red   int    `json:"red"`
		Green int    `json:"green"`
		Blue  int    `json:"blue"`
	} `json:"color"`
	EffectiveTime string `json:"effectiveTime"`
	OnsetTime     string `json:"onsetTime"`
	ExpireTime    string `json:"expireTime"`
	Headline      string `json:"headline"`
	Description   string `json:"description"`
	Instruction   string `json:"instruction"`
}

type qwWarningResp struct {
	Metadata qwMetadata `json:"metadata"`
	Alerts   []qwAlert  `json:"alerts"`
}

type qwGeoLocation struct {
	Name      string `json:"name"`
	ID        string `json:"id"`
	Lat       string `json:"lat"`
	Lon       string `json:"lon"`
	Adm2      string `json:"adm2"`
	Adm1      string `json:"adm1"`
	Country   string `json:"country"`
	Tz        string `json:"tz"`
	UtcOffset string `json:"utcOffset"`
	Type      string `json:"type"`
	Rank      string `json:"rank"`
}

type qwGeoResp struct {
	Code     string          `json:"code"`
	Location []qwGeoLocation `json:"location"`
	Refer    struct {
		Sources []string `json:"sources"`
		License []string `json:"license"`
	} `json:"refer"`
}

type qwIndexDay struct {
	Date     string `json:"date"`
	Type     string `json:"type"`
	Name     string `json:"name"`
	Level    string `json:"level"`
	Category string `json:"category"`
	Text     string `json:"text"`
}

type qwIndicesResp struct {
	Code       string       `json:"code"`
	UpdateTime string       `json:"updateTime"`
	Daily      []qwIndexDay `json:"daily"`
	Refer      struct {
		Sources []string `json:"sources"`
		License []string `json:"license"`
	} `json:"refer"`
}

type qwMinute struct {
	FxTime string `json:"fxTime"`
	Precip string `json:"precip"`
	Type   string `json:"type"`
}

type qwMinutelyResp struct {
	Code       string     `json:"code"`
	Summary    string     `json:"summary"`
	UpdateTime string     `json:"updateTime"`
	Minutely   []qwMinute `json:"minutely"`
}

// Normalized API DTOs returned to the browser.

type LocationDTO struct {
	ID        string  `json:"id"`
	Name      string  `json:"name"`
	Adm1      string  `json:"adm1"`
	Adm2      string  `json:"adm2"`
	Country   string  `json:"country"`
	Lat       float64 `json:"lat"`
	Lon       float64 `json:"lon"`
	Tz        string  `json:"tz"`
	UtcOffset string  `json:"utcOffset"`
	Rank      string  `json:"rank"`
}

type WindDTO struct {
	Degree  int     `json:"degree"`
	Compass string  `json:"compass"`
	SpeedMs float64 `json:"speedMs"`
	Scale   int     `json:"scale"`
}

type CurrentDTO struct {
	Time          string  `json:"time"`
	ConditionCode string  `json:"conditionCode"`
	ConditionText string  `json:"conditionText"`
	TempC         float64 `json:"tempC"`
	FeelsLikeC    float64 `json:"feelsLikeC"`
	Humidity      float64 `json:"humidity"`
	Wind          WindDTO `json:"wind"`
	GustMs        float64 `json:"gustMs"`
	PrecipMm      float64 `json:"precipMm"`
	PrecipType    string  `json:"precipType"`
	PressureHpa   float64 `json:"pressureHpa"`
	VisibilityM   float64 `json:"visibilityM"`
	DewPointC     float64 `json:"dewPointC"`
	CloudCover    float64 `json:"cloudCover"`
	UVIndex       float64 `json:"uvIndex"`
}

type HourlyDTO struct {
	Time              string  `json:"time"`
	ConditionCode     string  `json:"conditionCode"`
	ConditionText     string  `json:"conditionText"`
	TempC             float64 `json:"tempC"`
	FeelsLikeC        float64 `json:"feelsLikeC"`
	Humidity          float64 `json:"humidity"`
	Wind              WindDTO `json:"wind"`
	PrecipProbability float64 `json:"precipProbability"`
	PrecipMm          float64 `json:"precipMm"`
	PrecipType        string  `json:"precipType"`
	UVIndex           float64 `json:"uvIndex"`
	CloudCover        float64 `json:"cloudCover"`
}

type DailyDTO struct {
	Date              string  `json:"date"`
	StartTime         string  `json:"startTime"`
	EndTime           string  `json:"endTime"`
	ConditionCode     string  `json:"conditionCode"`
	ConditionText     string  `json:"conditionText"`
	NightCode         string  `json:"nightCode"`
	NightText         string  `json:"nightText"`
	TempMaxC          float64 `json:"tempMaxC"`
	TempMinC          float64 `json:"tempMinC"`
	TempAvgC          float64 `json:"tempAvgC"`
	UVIndexMax        float64 `json:"uvIndexMax"`
	Sunrise           string  `json:"sunrise"`
	Sunset            string  `json:"sunset"`
	PrecipProbability float64 `json:"precipProbability"`
	PrecipMm          float64 `json:"precipMm"`
	PrecipType        string  `json:"precipType"`
	Wind              WindDTO `json:"wind"`
	Humidity          float64 `json:"humidity"`
	CloudCover        float64 `json:"cloudCover"`
}

type AirColorDTO struct {
	R int     `json:"r"`
	G int     `json:"g"`
	B int     `json:"b"`
	A float64 `json:"a"`
}

type PollutantDTO struct {
	Code     string  `json:"code"`
	Name     string  `json:"name"`
	FullName string  `json:"fullName"`
	Value    float64 `json:"value"`
	Unit     string  `json:"unit"`
	AQI      float64 `json:"aqi"`
}

type AirDTO struct {
	AQI                  float64        `json:"aqi"`
	IndexCode            string         `json:"indexCode"`
	IndexName            string         `json:"indexName"`
	Level                string         `json:"level"`
	LevelNum             int            `json:"levelNum"`
	Category             string         `json:"category"`
	PrimaryPollutant     string         `json:"primaryPollutant"`
	PrimaryPollutantName string         `json:"primaryPollutantName"`
	Color                AirColorDTO    `json:"color"`
	HealthEffect         string         `json:"healthEffect"`
	HealthGeneral        string         `json:"healthGeneral"`
	HealthSensitive      string         `json:"healthSensitive"`
	Pollutants           []PollutantDTO `json:"pollutants"`
}

type WarningDTO struct {
	ID          string      `json:"id"`
	Sender      string      `json:"sender"`
	Issued      string      `json:"issued"`
	Event       string      `json:"event"`
	Severity    string      `json:"severity"`
	ColorCode   string      `json:"colorCode"`
	Color       AirColorDTO `json:"color"`
	Headline    string      `json:"headline"`
	Description string      `json:"description"`
	Instruction string      `json:"instruction"`
	Effective   string      `json:"effective"`
	Expire      string      `json:"expire"`
}

type OverviewDTO struct {
	Current             CurrentDTO   `json:"current"`
	Hourly              []HourlyDTO  `json:"hourly"`
	Daily               []DailyDTO   `json:"daily"`
	Air                 *AirDTO      `json:"air"`
	Warnings            []WarningDTO `json:"warnings"`
	Attributions        []string     `json:"attributions"`
	WarningAttributions []string     `json:"warningAttributions"`
	UpdatedAt           string       `json:"updatedAt"`
	ServerTime          string       `json:"serverTime"`
}

type IndexDTO struct {
	Date     string `json:"date"`
	Type     string `json:"type"`
	Name     string `json:"name"`
	Level    string `json:"level"`
	Category string `json:"category"`
	Text     string `json:"text"`
}

type MinutelyPoint struct {
	Time   string  `json:"time"`
	Precip float64 `json:"precip"`
}

type MinutelyDTO struct {
	Summary    string          `json:"summary"`
	UpdateTime string          `json:"updateTime"`
	Items      []MinutelyPoint `json:"items"`
}
