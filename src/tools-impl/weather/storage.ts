import type { WeatherLocation, WeatherPrefs } from "./types";

export const STORAGE_KEY = "nicetools.weather.v1";

export const DEFAULT_LOCATION: WeatherLocation = {
  id: "101280101",
  name: "广州",
  adm1: "广东省",
  adm2: "广州",
  country: "中国",
  lat: 23.13,
  lon: 113.28,
  tz: "Asia/Shanghai",
  utcOffset: "+08:00",
};

export const HOT_CITIES: WeatherLocation[] = [
  DEFAULT_LOCATION,
  { id: "101010100", name: "北京", adm1: "北京市", adm2: "北京", country: "中国", lat: 39.9, lon: 116.41, tz: "Asia/Shanghai", utcOffset: "+08:00" },
  { id: "101020100", name: "上海", adm1: "上海市", adm2: "上海", country: "中国", lat: 31.23, lon: 121.47, tz: "Asia/Shanghai", utcOffset: "+08:00" },
  { id: "101280601", name: "深圳", adm1: "广东省", adm2: "深圳", country: "中国", lat: 22.54, lon: 114.06, tz: "Asia/Shanghai", utcOffset: "+08:00" },
  { id: "101210101", name: "杭州", adm1: "浙江省", adm2: "杭州", country: "中国", lat: 30.27, lon: 120.16, tz: "Asia/Shanghai", utcOffset: "+08:00" },
  { id: "101270101", name: "成都", adm1: "四川省", adm2: "成都", country: "中国", lat: 30.57, lon: 104.07, tz: "Asia/Shanghai", utcOffset: "+08:00" },
  { id: "101200101", name: "武汉", adm1: "湖北省", adm2: "武汉", country: "中国", lat: 30.59, lon: 114.31, tz: "Asia/Shanghai", utcOffset: "+08:00" },
  { id: "101110101", name: "西安", adm1: "陕西省", adm2: "西安", country: "中国", lat: 34.34, lon: 108.94, tz: "Asia/Shanghai", utcOffset: "+08:00" },
];

function isLocation(value: unknown): value is WeatherLocation {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return typeof v.id === "string" && typeof v.name === "string" &&
    typeof v.lat === "number" && Number.isFinite(v.lat) &&
    typeof v.lon === "number" && Number.isFinite(v.lon) &&
    typeof v.tz === "string" && typeof v.country === "string";
}

export function sameLocation(a: WeatherLocation, b: WeatherLocation): boolean {
  return a.id === b.id || (Math.abs(a.lat - b.lat) < 0.02 && Math.abs(a.lon - b.lon) < 0.02);
}

export function addFavorite(list: WeatherLocation[], location: WeatherLocation): WeatherLocation[] {
  if (list.some((item) => sameLocation(item, location))) return list;
  return [location, ...list].slice(0, 12);
}

export function loadPrefs(): WeatherPrefs {
  const fallback: WeatherPrefs = { favorites: [], current: null, unit: "c" };
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<WeatherPrefs> | null;
    if (!parsed || typeof parsed !== "object") return fallback;
    const favorites = Array.isArray(parsed.favorites)
      ? parsed.favorites.filter(isLocation).slice(0, 12)
      : [];
    return {
      favorites,
      current: isLocation(parsed.current) ? parsed.current : null,
      unit: parsed.unit === "f" ? "f" : "c",
    };
  } catch {
    return fallback;
  }
}

export function savePrefs(prefs: WeatherPrefs): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Storage can be disabled; the page still works for the current session.
  }
}
