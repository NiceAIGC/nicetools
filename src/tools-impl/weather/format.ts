import type { DailyWeather, WeatherLocation, WeatherOverview } from "./types";
import { windCompassLabel } from "./weather-codes";

export function formatTemp(c: number, unit: "c" | "f"): string {
  const value = unit === "f" ? c * 9 / 5 + 32 : c;
  return `${Math.round(value)}°`;
}

export function formatTempNumber(c: number, unit: "c" | "f"): string {
  const value = unit === "f" ? c * 9 / 5 + 32 : c;
  return `${Math.round(value)}`;
}

export function formatSpeed(ms: number): string {
  if (!Number.isFinite(ms)) return "—";
  return `${ms.toFixed(ms >= 10 ? 0 : 1)} m/s`;
}

export function formatKmh(ms: number): string {
  if (!Number.isFinite(ms)) return "—";
  return `${Math.round(ms * 3.6)} km/h`;
}

export function formatVisibility(meters: number): string {
  if (!Number.isFinite(meters)) return "—";
  if (meters >= 1000) return `${(meters / 1000).toFixed(meters >= 10000 ? 0 : 1)} km`;
  return `${Math.round(meters)} m`;
}

function dateFrom(iso: string): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function intl(tz: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat("zh-CN", { timeZone: tz || "Asia/Shanghai", ...options });
  } catch {
    return new Intl.DateTimeFormat("zh-CN", options);
  }
}

export function formatHour(iso: string, tz: string): string {
  const d = dateFrom(iso);
  if (!d) return "--:--";
  const parts = intl(tz, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const h = parts.find((p) => p.type === "hour")?.value ?? "00";
  const m = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${h}:${m}`;
}

export function formatDateTime(iso: string, tz: string): string {
  const d = dateFrom(iso);
  if (!d) return "时间未知";
  return intl(tz, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
}

export function formatFullDateTime(iso: string, tz: string): string {
  const d = dateFrom(iso);
  if (!d) return "时间未知";
  return intl(tz, { year: "numeric", month: "long", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
}

export function formatWeekday(iso: string, tz: string): string {
  const d = dateFrom(iso);
  if (!d) return "";
  return intl(tz, { weekday: "short" }).format(d);
}

export function formatShortDate(date: string): string {
  const [, m, d] = date.split("-");
  if (!m || !d) return date;
  return `${Number(m)}/${Number(d)}`;
}

export function formatDayLabel(day: DailyWeather, index: number, tz: string): string {
  if (index === 0) return "今天";
  if (index === 1) return "明天";
  return formatWeekday(day.startTime, tz);
}

export function formatUpdated(iso: string, tz: string): string {
  const d = dateFrom(iso);
  if (!d) return "更新时间未知";
  return intl(tz, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
}

export function timePart(iso: string): string {
  return iso.slice(11, 16);
}

export function windSummary(wind: { compass: string; speedMs: number; scale: number }): string {
  const direction = windCompassLabel(wind.compass);
  const scale = wind.scale > 0 ? `${wind.scale} 级` : "风力未知";
  return `${direction} ${scale} · ${formatSpeed(wind.speedMs)}`;
}

export function buildWeatherSummary(overview: WeatherOverview, location: WeatherLocation, unit: "c" | "f"): string {
  const cur = overview.current;
  const today = overview.daily[0];
  const lines = [
    `${location.adm1 || location.country} ${location.name} 天气`,
    `当前：${cur.conditionText}，${formatTemp(cur.tempC, unit)}（体感 ${formatTemp(cur.feelsLikeC, unit)}），湿度 ${Math.round(cur.humidity)}%，${windSummary(cur.wind)}`,
  ];
  if (today) {
    lines.push(`今日：${today.conditionText}，${formatTemp(today.tempMinC, unit)} ~ ${formatTemp(today.tempMaxC, unit)}，降水概率 ${Math.round(today.precipProbability)}%`);
  }
  if (overview.air) {
    lines.push(`空气质量：${overview.air.category}，AQI ${Math.round(overview.air.aqi)}，首要污染物 ${overview.air.primaryPollutantName || "—"}`);
  }
  if (overview.warnings.length > 0) {
    lines.push(`预警：${overview.warnings[0].headline}`);
  }
  lines.push(`数据：和风天气 · 更新于 ${formatUpdated(overview.updatedAt, location.tz)}`);
  return lines.join("\n");
}
