export interface WeatherLocation {
  id: string;
  name: string;
  adm1: string;
  adm2: string;
  country: string;
  lat: number;
  lon: number;
  tz: string;
  utcOffset: string;
  rank?: string;
}

export interface Wind {
  degree: number;
  compass: string;
  speedMs: number;
  scale: number;
}

export interface CurrentWeather {
  time: string;
  conditionCode: string;
  conditionText: string;
  tempC: number;
  feelsLikeC: number;
  humidity: number;
  wind: Wind;
  gustMs: number;
  precipMm: number;
  precipType: string;
  pressureHpa: number;
  visibilityM: number;
  dewPointC: number;
  cloudCover: number;
  uvIndex: number;
}

export interface HourlyWeather {
  time: string;
  conditionCode: string;
  conditionText: string;
  tempC: number;
  feelsLikeC: number;
  humidity: number;
  wind: Wind;
  precipProbability: number;
  precipMm: number;
  precipType: string;
  uvIndex: number;
  cloudCover: number;
}

export interface DailyWeather {
  date: string;
  startTime: string;
  endTime: string;
  conditionCode: string;
  conditionText: string;
  nightCode: string;
  nightText: string;
  tempMaxC: number;
  tempMinC: number;
  tempAvgC: number;
  uvIndexMax: number;
  sunrise: string;
  sunset: string;
  precipProbability: number;
  precipMm: number;
  precipType: string;
  wind: Wind;
  humidity: number;
  cloudCover: number;
}

export interface AirColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface Pollutant {
  code: string;
  name: string;
  fullName: string;
  value: number;
  unit: string;
  aqi: number;
}

export interface AirQuality {
  aqi: number;
  indexCode: string;
  indexName: string;
  level: string;
  levelNum: number;
  category: string;
  primaryPollutant: string;
  primaryPollutantName: string;
  color: AirColor;
  healthEffect: string;
  healthGeneral: string;
  healthSensitive: string;
  pollutants: Pollutant[];
}

export interface WeatherWarning {
  id: string;
  sender: string;
  issued: string;
  event: string;
  severity: string;
  colorCode: string;
  color: AirColor;
  headline: string;
  description: string;
  instruction: string;
  effective: string;
  expire: string;
}

export interface WeatherOverview {
  current: CurrentWeather;
  hourly: HourlyWeather[];
  daily: DailyWeather[];
  air: AirQuality | null;
  warnings: WeatherWarning[];
  attributions: string[];
  warningAttributions: string[];
  updatedAt: string;
  serverTime: string;
}

export interface LocationListResponse {
  items: WeatherLocation[];
}

export interface LifeIndex {
  date: string;
  type: string;
  name: string;
  level: string;
  category: string;
  text: string;
}

export interface IndicesResponse {
  items: LifeIndex[];
  updatedAt: string;
}

export interface MinutelyPoint {
  time: string;
  precip: number;
}

export interface MinutelyResponse {
  summary: string;
  updateTime: string;
  items: MinutelyPoint[];
}

export interface WeatherPrefs {
  favorites: WeatherLocation[];
  current: WeatherLocation | null;
  unit: "c" | "f";
}
