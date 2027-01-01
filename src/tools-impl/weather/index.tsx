import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  Accordion,
  AccordionItem,
  addToast,
  Alert,
  Button,
  Card,
  CardBody,
  CardHeader,
  Input,
} from "@heroui/react";
import { copyText } from "../../utils/copyText";
import {
  fetchIndices,
  fetchMinutely,
  fetchOverview,
  resolveLocation,
  searchLocations,
} from "./api";
import { HourlyChart } from "./chart";
import {
  buildWeatherSummary,
  formatDateTime,
  formatDayLabel,
  formatFullDateTime,
  formatHour,
  formatShortDate,
  formatSpeed,
  formatTemp,
  formatVisibility,
  windSummary,
} from "./format";
import {
  DEFAULT_LOCATION,
  HOT_CITIES,
  addFavorite,
  loadPrefs,
  sameLocation,
  savePrefs,
} from "./storage";
import type {
  AirQuality,
  DailyWeather,
  HourlyWeather,
  LifeIndex,
  MinutelyResponse,
  WeatherLocation,
  WeatherOverview,
  WeatherPrefs,
} from "./types";
import {
  CopyIcon,
  LocateIcon,
  MetricIcon,
  RefreshIcon,
  WarningIcon,
  WeatherIcon,
} from "./weather-icons";
import {
  LIFE_INDEX_ORDER,
  warningColorLabel,
  warningTone,
  windCompassLabel,
} from "./weather-codes";

function CloseIcon({ size = 14 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="m6 6 12 12M18 6 6 18" />
    </svg>
  );
}

function DropIcon({ size = 14 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3.5c3.2 4 6.2 7.2 6.2 11A6.2 6.2 0 0 1 12 20.7a6.2 6.2 0 0 1-6.2-6.2c0-3.8 3-7 6.2-11Z" />
    </svg>
  );
}

function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

function aqiColorStyle(color: { r: number; g: number; b: number; a: number }): CSSProperties {
  return {
    backgroundColor: `rgba(${color.r}, ${color.g}, ${color.b}, 0.14)`,
    borderColor: `rgba(${color.r}, ${color.g}, ${color.b}, 0.5)`,
  };
}

const POLLUTANT_LABELS: Record<string, string> = {
  pm2p5: "PM2.5",
  pm10: "PM10",
  no2: "NO₂",
  so2: "SO₂",
  co: "CO",
  o3: "O₃",
};

function pollutantLabel(code: string, fallback: string): string {
  return POLLUTANT_LABELS[code] ?? fallback;
}

function MetricCell({
  icon,
  label,
  value,
  hint,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-large border border-default-200/70 bg-background/60 px-3.5 py-3">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-default-100/80 text-default-500">{icon}</span>
      <span className="min-w-0">
        <span className="block text-[11px] leading-4 text-default-500">{label}</span>
        <span className="mt-0.5 block truncate text-[15px] font-semibold leading-5 text-foreground">{value}</span>
        {hint ? <span className="block truncate text-[10px] leading-4 text-default-400">{hint}</span> : null}
      </span>
    </div>
  );
}

function WarningBanner({ warning, tz }: { warning: WeatherOverview["warnings"][number]; tz: string }) {
  const description = warning.description || warning.headline;
  return (
    <details className={`group rounded-large border px-3.5 py-2.5 ${warningTone(warning.colorCode)}`}>
      <summary className="flex cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
        <span className="inline-flex shrink-0 items-center"><WarningIcon size={17} /></span>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold leading-5">
          {warning.headline || `${warning.sender || "气象部门"}发布${warning.event || "天气"}预警`}
        </span>
        <span className="hidden shrink-0 text-[11px] opacity-65 sm:inline">
          {warning.sender || "气象部门"} · {formatDateTime(warning.issued, tz)}
        </span>
        <span className="shrink-0 rounded-full border border-current/25 px-2 py-0.5 text-[11px] font-medium opacity-80">
          {warningColorLabel(warning.colorCode)}预警
        </span>
        <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="shrink-0 opacity-60 transition-transform group-open:rotate-180">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </summary>
      {description ? (
        <p className="mt-2 whitespace-pre-wrap border-t border-current/15 pt-2 text-xs leading-5 opacity-90">{description}</p>
      ) : null}
      {warning.instruction ? (
        <p className="mt-1.5 whitespace-pre-wrap text-xs leading-5 opacity-75">防御指南：{warning.instruction}</p>
      ) : null}
      <p className="mt-1.5 text-[11px] opacity-65 sm:hidden">
        {warning.sender || "气象部门"} · {formatDateTime(warning.issued, tz)}
      </p>
    </details>
  );
}

function AQIBadge({ air }: { air: AirQuality }) {
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold"
      style={aqiColorStyle(air.color)}
    >
      <span
        className="inline-block h-1.5 w-1.5 rounded-full"
        style={{ backgroundColor: `rgb(${air.color.r}, ${air.color.g}, ${air.color.b})` }}
      />
      AQI {Math.round(air.aqi)} · {air.category}
    </span>
  );
}

function AirQualityCard({ air }: { air: AirQuality | null }) {
  if (!air) {
    return (
      <Card className="h-full border border-default-200/80 shadow-none">
        <CardHeader className="pb-2"><h3 className="text-base font-semibold">空气质量</h3></CardHeader>
        <CardBody className="pt-0 text-sm text-default-500">当前地区暂无空气质量数据。</CardBody>
      </Card>
    );
  }
  const color = `rgb(${air.color.r}, ${air.color.g}, ${air.color.b})`;
  return (
    <Card className="h-full border border-default-200/80 shadow-none">
      <CardHeader className="flex-wrap items-center justify-between gap-2 pb-2">
        <div>
          <h3 className="text-base font-semibold">空气质量</h3>
          <p className="text-[11px] text-default-400">AQI 中国标准</p>
        </div>
        <span className="text-[11px] text-default-400">{air.indexName || air.indexCode}</span>
      </CardHeader>
      <CardBody className="pt-0">
        <div className="grid gap-3 xl:grid-cols-[minmax(0,220px)_minmax(0,1fr)]">
          <div className="flex flex-col justify-between gap-3 rounded-large border p-4" style={aqiColorStyle(air.color)}>
            <div className="flex items-center gap-3">
              <span className="grid h-16 w-16 shrink-0 place-items-center rounded-full bg-background/70 text-2xl font-bold" style={{ color }}>
                {Math.round(air.aqi)}
              </span>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-foreground">AQI · {air.category}</div>
                <div className="mt-0.5 text-[11px] text-default-500">
                  首要污染物 {air.primaryPollutantName || "—"}
                </div>
              </div>
            </div>
            {air.healthEffect ? <p className="text-xs leading-5 text-default-600">{air.healthEffect}</p> : null}
          </div>

          <div className="flex min-w-0 flex-col gap-3">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {air.pollutants.map((p) => (
                <div key={p.code} className="rounded-large border border-default-200/70 bg-background/50 px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-default-500">{pollutantLabel(p.code, p.name)}</span>
                    {p.aqi > 0 ? <span className="text-[10px] text-default-400">分指数 {Math.round(p.aqi)}</span> : null}
                  </div>
                  <div className="mt-1 text-base font-semibold leading-5">
                    {p.value} <span className="text-[10px] font-normal text-default-400">{p.unit}</span>
                  </div>
                </div>
              ))}
            </div>
            <div className="grid gap-1 text-[11px] leading-5 text-default-500 sm:grid-cols-2">
              {air.healthGeneral ? <p><span className="text-default-400">一般人群：</span>{air.healthGeneral}</p> : null}
              {air.healthSensitive ? <p><span className="text-default-400">敏感人群：</span>{air.healthSensitive}</p> : null}
            </div>
          </div>
        </div>
      </CardBody>
    </Card>
  );
}

function HourlyCard({
  hours,
  tz,
  selectedLabel,
  unit,
}: {
  hours: HourlyWeather[];
  tz: string;
  selectedLabel: string;
  unit: "c" | "f";
}) {
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    setActiveIndex(0);
  }, [selectedLabel, hours.length]);

  const safeIndex = Math.max(0, Math.min(activeIndex, hours.length - 1));
  const active = hours[safeIndex];

  return (
    <Card className="border border-default-200/80 shadow-none">
      <CardHeader className="flex-wrap items-start justify-between gap-2 pb-2">
        <div>
          <h3 className="text-base font-semibold">逐小时预报 · {selectedLabel}</h3>
          <p className="text-[11px] text-default-400">悬停或点击曲线查看该小时详情</p>
        </div>
        {hours.length > 0 ? (
          <span className="rounded-full bg-default-100 px-2.5 py-1 text-[11px] text-default-500">
            共 {hours.length} 小时
          </span>
        ) : null}
      </CardHeader>
      <CardBody className="gap-4 pt-0">
        {hours.length === 0 || !active ? (
          <p className="py-8 text-center text-sm text-default-500">该日期超出逐小时预报范围</p>
        ) : (
          <>
            <HourlyChart hours={hours} tz={tz} unit={unit} activeIndex={safeIndex} onActive={setActiveIndex} />

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-large border border-default-200/70 bg-default-50/70 px-3.5 py-2.5 text-xs text-default-600 dark:bg-default-100/10">
              <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                {formatHour(active.time, tz)}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <WeatherIcon code={active.conditionCode} size={20} />
                {active.conditionText}
              </span>
              <span>气温 <strong className="text-foreground">{formatTemp(active.tempC, unit)}</strong></span>
              <span>体感 {formatTemp(active.feelsLikeC, unit)}</span>
              <span>降水 <strong className="text-sky-600 dark:text-sky-400">{Math.round(active.precipProbability)}%</strong> · {active.precipMm.toFixed(1)} mm</span>
              <span>湿度 {Math.round(active.humidity)}%</span>
              <span>{windSummary(active.wind)}</span>
            </div>

            <div className="flex gap-2 overflow-x-auto pb-1">
              {hours.map((h, i) => {
                const selected = i === safeIndex;
                return (
                  <button
                    key={h.time}
                    type="button"
                    onMouseEnter={() => setActiveIndex(i)}
                    onFocus={() => setActiveIndex(i)}
                    onClick={() => setActiveIndex(i)}
                    className={`flex min-w-[84px] shrink-0 flex-col items-center gap-1 rounded-large border px-2 py-2.5 text-center transition-colors ${
                      selected
                        ? "border-primary/40 bg-primary-50/70 dark:bg-primary-900/20"
                        : "border-default-200/60 bg-background/45 hover:border-default-300 hover:bg-default-50"
                    }`}
                  >
                    <span className="text-[11px] text-default-500">{formatHour(h.time, tz)}</span>
                    <WeatherIcon code={h.conditionCode} size={28} />
                    <span className="text-sm font-semibold leading-5">{formatTemp(h.tempC, unit)}</span>
                    <span className="max-w-full truncate text-[10px] text-default-500">{h.conditionText}</span>
                    <span className="inline-flex items-center gap-0.5 text-[10px] text-sky-600 dark:text-sky-400">
                      <DropIcon size={10} />
                      {Math.round(h.precipProbability)}%
                    </span>
                  </button>
                );
              })}
            </div>
          </>
        )}
      </CardBody>
    </Card>
  );
}

function DailyForecast({
  days,
  tz,
  unit,
  selectedDate,
  onSelect,
  expanded,
  onToggle,
}: {
  days: DailyWeather[];
  tz: string;
  unit: "c" | "f";
  selectedDate: string;
  onSelect: (date: string) => void;
  expanded: boolean;
  onToggle: () => void;
}) {
  const shown = expanded ? days : days.slice(0, 7);

  return (
    <Card className="border border-default-200/80 shadow-none">
      <CardHeader className="flex-wrap items-start justify-between gap-2 pb-2">
        <div>
          <h3 className="text-base font-semibold">天气预报</h3>
          <p className="text-[11px] text-default-400">左右滑动查看，点击日期切换上方逐小时预报</p>
        </div>
        {days.length > 7 ? (
          <Button size="sm" variant="flat" radius="full" onPress={onToggle}>
            {expanded ? "收起为 7 天" : "展开 15 天"}
          </Button>
        ) : null}
      </CardHeader>
      <CardBody className="pt-0">
        <div className="-mx-1 flex snap-x gap-2.5 overflow-x-auto px-1 pb-2">
          {shown.map((day, index) => {
            const label = formatDayLabel(day, index, tz);
            const selected = day.date === selectedDate;
            const prob = Math.round(day.precipProbability);
            const wind = `${windCompassLabel(day.wind.compass)}${day.wind.scale > 0 ? ` ${day.wind.scale} 级` : ""}`;
            const condition = day.nightText && day.nightText !== day.conditionText
              ? `${day.conditionText}转${day.nightText}`
              : day.conditionText;

            return (
              <button
                key={day.date}
                type="button"
                onClick={() => onSelect(day.date)}
                className={`flex min-w-[148px] flex-1 basis-[148px] snap-start flex-col items-center gap-2 rounded-large border px-3 py-3.5 text-center transition-colors ${
                  selected
                    ? "border-primary/40 bg-primary-50/65 dark:bg-primary-900/20"
                    : "border-default-200/70 bg-background/45 hover:border-default-300 hover:bg-default-50"
                }`}
              >
                <span className="flex w-full items-baseline justify-between">
                  <span className="text-sm font-semibold leading-5">{label}</span>
                  <span className="text-[11px] text-default-400">{formatShortDate(day.date)}</span>
                </span>
                <WeatherIcon code={day.conditionCode} size={46} />
                <span className="min-h-8 text-xs font-medium leading-4">{condition}</span>
                <span className="flex items-baseline gap-1.5 leading-none">
                  <span className="text-2xl font-semibold">{formatTemp(day.tempMaxC, unit)}</span>
                  <span className="text-sm text-default-500">{formatTemp(day.tempMinC, unit)}</span>
                </span>
                <span className="mt-auto flex w-full flex-col gap-1 border-t border-default-200/70 pt-2 text-[11px] text-default-500">
                  <span className="flex items-center justify-between gap-1">
                    <span className="inline-flex items-center gap-1">
                      <DropIcon size={11} />
                      降水
                    </span>
                    <span className="font-medium text-sky-600 dark:text-sky-400">{prob}%</span>
                  </span>
                  {day.precipMm > 0 ? <span className="text-right text-[10px] text-default-400">{day.precipMm.toFixed(1)} mm</span> : null}
                  <span className="flex justify-between gap-1">
                    <span>风</span>
                    <span className="truncate text-default-600">{wind || "—"}</span>
                  </span>
                  <span className="flex justify-between gap-1">
                    <span>湿度</span>
                    <span className="text-default-600">{Math.round(day.humidity)}%</span>
                  </span>
                  <span className="flex justify-between gap-1">
                    <span>紫外线</span>
                    <span className="text-default-600">{Math.round(day.uvIndexMax)}</span>
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </CardBody>
    </Card>
  );
}

function LifeIndicesCard({
  items,
  loading,
}: {
  items: LifeIndex[];
  loading: boolean;
}) {
  const [showAll, setShowAll] = useState(false);
  const sorted = useMemo(() => {
    const order = new Map(LIFE_INDEX_ORDER.map((name, index) => [name, index]));
    return [...items].sort((a, b) => (order.get(a.name) ?? 99) - (order.get(b.name) ?? 99));
  }, [items]);
  if (!loading && sorted.length === 0) return null;
  const visible = showAll ? sorted : sorted.slice(0, 8);
  return (
    <Card className="border border-default-200/80 shadow-none">
      <CardHeader className="flex-wrap items-center justify-between gap-2 pb-2">
        <div>
          <h3 className="text-base font-semibold">生活指数</h3>
          <p className="text-[11px] text-default-400">根据当前天气给出的生活建议</p>
        </div>
        {sorted.length > 8 ? (
          <Button size="sm" variant="flat" radius="full" onPress={() => setShowAll((v) => !v)}>
            {showAll ? "收起" : "展开全部"}
          </Button>
        ) : null}
      </CardHeader>
      <CardBody className="pt-0">
        {loading ? (
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-24 animate-pulse rounded-large bg-default-100" />
            ))}
          </div>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
            {visible.map((item) => (
              <div key={`${item.type}-${item.name}`} className="rounded-large border border-default-200/70 bg-background/45 px-3.5 py-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold">{item.name}</span>
                  <span className="shrink-0 rounded-full bg-default-100 px-2 py-0.5 text-[11px] text-default-600">{item.category}</span>
                </div>
                {item.text ? <p className="mt-1.5 text-xs leading-5 text-default-500">{item.text}</p> : null}
              </div>
            ))}
          </div>
        )}
      </CardBody>
    </Card>
  );
}

function MinutelyCard({
  location,
  data,
  loading,
  error,
  onLoad,
}: {
  location: WeatherLocation;
  data: MinutelyResponse | null;
  loading: boolean;
  error: string;
  onLoad: () => void;
}) {
  if (!location.country.includes("中国") && location.tz !== "Asia/Shanghai") return null;
  const maxPrecip = data ? Math.max(0.1, ...data.items.map((p) => p.precip)) : 0.1;
  const totalPrecip = data ? data.items.reduce((sum, point) => sum + point.precip, 0) : 0;
  const peakPrecip = data && data.items.length > 0 ? Math.max(...data.items.map((point) => point.precip)) : 0;

  return (
    <Card className="h-full border border-default-200/80 shadow-none">
      <CardHeader className="flex-wrap items-center justify-between gap-2 pb-2">
        <div>
          <h3 className="text-base font-semibold">分钟级降水</h3>
          <p className="text-[11px] text-default-400">未来 2 小时 · 每 5 分钟更新</p>
        </div>
        {!data ? (
          <Button size="sm" variant="flat" radius="full" isLoading={loading} onPress={onLoad}>
            查看未来 2 小时
          </Button>
        ) : null}
      </CardHeader>
      <CardBody className="flex h-full flex-col gap-3 pt-0">
        {error ? <Alert color="warning" variant="flat" title="分钟级降水不可用" description={error} /> : null}
        {!data && !error ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-large border border-dashed border-default-200 px-4 py-10 text-center">
            <span className="grid h-10 w-10 place-items-center rounded-full bg-sky-50 text-sky-500 dark:bg-sky-950/40">
              <DropIcon size={20} />
            </span>
            <p className="text-xs leading-5 text-default-500">中国区域 1 公里精度，点击右上角加载未来 2 小时降水。</p>
            <p className="text-[11px] text-default-400">不会随页面刷新自动消耗请求额度</p>
          </div>
        ) : null}
        {data ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-semibold">{data.summary || "未来两小时降水趋势"}</p>
              <p className="text-[11px] text-default-400">更新于 {formatDateTime(data.updateTime, location.tz)}</p>
            </div>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-large border border-default-200/70 bg-background/50 px-2 py-2.5">
                <div className="text-[10px] text-default-400">累计降水</div>
                <div className="mt-0.5 text-sm font-semibold">{totalPrecip.toFixed(2)} <span className="text-[10px] font-normal text-default-400">mm</span></div>
              </div>
              <div className="rounded-large border border-default-200/70 bg-background/50 px-2 py-2.5">
                <div className="text-[10px] text-default-400">峰值</div>
                <div className="mt-0.5 text-sm font-semibold">{peakPrecip.toFixed(2)} <span className="text-[10px] font-normal text-default-400">mm</span></div>
              </div>
              <div className="rounded-large border border-default-200/70 bg-background/50 px-2 py-2.5">
                <div className="text-[10px] text-default-400">数据点</div>
                <div className="mt-0.5 text-sm font-semibold">{data.items.length} <span className="text-[10px] font-normal text-default-400">个</span></div>
              </div>
            </div>
            <div className="relative h-28 overflow-hidden rounded-large border border-default-200/70 px-3 py-3">
              <span className="absolute left-3 top-1.5 text-[9px] text-default-400">{maxPrecip.toFixed(1)} mm</span>
              <div className="flex h-full items-end gap-1">
                {data.items.map((point) => (
                  <div
                    key={point.time}
                    className="flex h-full min-w-0 flex-1 items-end"
                    title={`${formatHour(point.time, location.tz)} · ${point.precip.toFixed(2)} mm`}
                  >
                    <span
                      className="w-full rounded-t-sm bg-gradient-to-t from-sky-500 to-cyan-300"
                      style={{ height: `${Math.max(2, Math.round((point.precip / maxPrecip) * 72))}px` }}
                    />
                  </div>
                ))}
              </div>
            </div>
            {data.items.length > 0 ? (
              <div className="flex justify-between text-[11px] text-default-400">
                <span>{formatHour(data.items[0].time, location.tz)}</span>
                <span>{formatHour(data.items[data.items.length - 1].time, location.tz)}</span>
              </div>
            ) : null}
          </>
        ) : null}
      </CardBody>
    </Card>
  );
}

function AttributionRow({ items }: { items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1">
      {items.map((item) => (
        /^https?:\/\//i.test(item) ? (
          <a key={item} href={item} target="_blank" rel="noreferrer" className="underline decoration-dotted underline-offset-2 hover:text-primary">
            {item.replace(/^https?:\/\//, "")}
          </a>
        ) : (
          <span key={item}>{item}</span>
        )
      ))}
    </div>
  );
}

function LoadingSkeleton() {
  return (
    <div className="flex flex-col gap-4">
      <Card className="border border-default-200/80 shadow-none">
        <CardBody className="grid gap-4 p-5 lg:grid-cols-[1.2fr_0.8fr]">
          <div className="flex flex-col gap-4">
            <div className="h-6 w-36 animate-pulse rounded-medium bg-default-100" />
            <div className="flex items-center gap-4">
              <div className="h-24 w-24 animate-pulse rounded-full bg-default-100" />
              <div className="space-y-2">
                <div className="h-12 w-32 animate-pulse rounded-medium bg-default-100" />
                <div className="h-5 w-24 animate-pulse rounded-medium bg-default-100" />
              </div>
            </div>
            <div className="h-4 w-64 animate-pulse rounded-medium bg-default-100" />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            {Array.from({ length: 6 }).map((_, i) => <div key={i} className="h-16 animate-pulse rounded-large bg-default-100" />)}
          </div>
        </CardBody>
      </Card>
      <div className="h-72 animate-pulse rounded-large bg-default-100" />
    </div>
  );
}

export default function WeatherTool() {
  const [prefs, setPrefs] = useState<WeatherPrefs>(() => loadPrefs());
  const [location, setLocation] = useState<WeatherLocation>(() => prefs.current ?? DEFAULT_LOCATION);
  const [unit, setUnit] = useState<"c" | "f">(prefs.unit);
  const [overview, setOverview] = useState<WeatherOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadTick, setReloadTick] = useState(0);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<WeatherLocation[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [selectedDate, setSelectedDate] = useState("");
  const [showAllDays, setShowAllDays] = useState(false);
  const [showAllWarnings, setShowAllWarnings] = useState(false);
  const [indices, setIndices] = useState<LifeIndex[]>([]);
  const [indicesLoading, setIndicesLoading] = useState(false);
  const [minutely, setMinutely] = useState<MinutelyResponse | null>(null);
  const [minutelyLoading, setMinutelyLoading] = useState(false);
  const [minutelyError, setMinutelyError] = useState("");
  const [geoNotice, setGeoNotice] = useState("");
  const [locating, setLocating] = useState(false);
  const didTryGeo = useRef(false);

  const updatePrefs = useCallback((next: WeatherPrefs) => {
    setPrefs(next);
    savePrefs(next);
  }, []);

  const applyLocation = useCallback((next: WeatherLocation, addToFavorites: boolean) => {
    const same = sameLocation(location, next);
    setLocation(next);
    setGeoNotice("");
    setPrefs((prev) => {
      const updated: WeatherPrefs = {
        ...prev,
        current: next,
        favorites: addToFavorites ? addFavorite(prev.favorites, next) : prev.favorites,
      };
      savePrefs(updated);
      return updated;
    });
    if (same) setReloadTick((v) => v + 1);
  }, [location]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setOverview(null);
    setSelectedDate("");
    setShowAllDays(false);
    setShowAllWarnings(false);
    setIndices([]);
    setMinutely(null);
    setMinutelyError("");
    setIndicesLoading(true);
    fetchOverview(location.lat, location.lon, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setOverview(data);
        setSelectedDate(data.daily[0]?.date ?? "");
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (isAbort(err) || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "天气数据加载失败");
        setLoading(false);
      });
    fetchIndices(location.lat, location.lon, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setIndices(data.items);
      })
      .catch(() => {
        if (!controller.signal.aborted) setIndices([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setIndicesLoading(false);
      });
    return () => controller.abort();
  }, [location.lat, location.lon, reloadTick]);

  const locate = useCallback((initial = false) => {
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      setGeoNotice("当前浏览器不支持定位，已默认显示广州");
      return;
    }
    if (!initial) setLocating(true);
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        try {
          const resolved = await resolveLocation(position.coords.latitude, position.coords.longitude);
          applyLocation(resolved, true);
          setGeoNotice("");
        } catch {
          setGeoNotice("定位成功，但无法解析所在城市，已保留当前地区");
        } finally {
          setLocating(false);
        }
      },
      (err) => {
        setLocating(false);
        if (err.code === 1) setGeoNotice("未授权定位，已默认显示广州");
        else setGeoNotice("定位失败，已默认显示广州");
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 300000 },
    );
  }, [applyLocation]);

  useEffect(() => {
    if (didTryGeo.current) return;
    didTryGeo.current = true;
    if (prefs.current) return;
    locate(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults([]);
      setSearchError("");
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setSearching(true);
      setSearchError("");
      searchLocations(q, controller.signal)
        .then((data) => {
          if (controller.signal.aborted) return;
          setSearchResults(data.items);
          setSearching(false);
        })
        .catch((err: unknown) => {
          if (isAbort(err) || controller.signal.aborted) return;
          setSearchResults([]);
          setSearchError(err instanceof Error ? err.message : "城市搜索失败");
          setSearching(false);
        });
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [searchQuery]);

  function chooseLocation(next: WeatherLocation) {
    applyLocation(next, true);
    setSearchQuery("");
    setSearchResults([]);
    setSearchError("");
    setGeoNotice("");
  }

  function changeUnit(next: "c" | "f") {
    setUnit(next);
    updatePrefs({ ...prefs, unit: next });
  }

  async function copySummary() {
    if (!overview) return;
    const ok = await copyText(buildWeatherSummary(overview, location, unit));
    addToast({ title: ok ? "已复制天气摘要" : "复制失败，请手动选择文本", color: ok ? "success" : "danger" });
  }

  function loadMinutely() {
    if (minutelyLoading) return;
    setMinutelyLoading(true);
    setMinutelyError("");
    fetchMinutely(location.lat, location.lon)
      .then((data) => setMinutely(data))
      .catch((err: unknown) => setMinutelyError(err instanceof Error ? err.message : "分钟级降水加载失败"))
      .finally(() => setMinutelyLoading(false));
  }

  const selectedDay = useMemo(() => {
    if (!overview) return null;
    return overview.daily.find((d) => d.date === selectedDate) ?? overview.daily[0] ?? null;
  }, [overview, selectedDate]);

  const dayHours = useMemo(() => {
    if (!overview || !selectedDay) return [];
    const firstDate = overview.daily[0]?.date;
    if (selectedDay.date === firstDate) return overview.hourly.slice(0, 24);
    return overview.hourly.filter((h) => h.time.slice(0, 10) === selectedDay.date);
  }, [overview, selectedDay]);

  const selectedDayLabel = useMemo(() => {
    if (!overview || !selectedDay) return "";
    const index = overview.daily.findIndex((d) => d.date === selectedDay.date);
    const label = `${formatDayLabel(selectedDay, Math.max(index, 0), location.tz)} ${formatShortDate(selectedDay.date)}`;
    return index === 0 ? `${label} · 未来 24 小时` : label;
  }, [overview, selectedDay, location.tz]);

  const allAttributions = useMemo(() => {
    if (!overview) return [];
    return Array.from(new Set([...overview.attributions, ...overview.warningAttributions]));
  }, [overview]);

  const current = overview?.current;
  const today = overview?.daily[0];
  const visibleWarnings = useMemo(() => {
    if (!overview) return [];
    return showAllWarnings ? overview.warnings : overview.warnings.slice(0, 3);
  }, [overview, showAllWarnings]);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="relative z-30 rounded-large border border-default-200/80 bg-content1/95 p-4 shadow-sm">
          <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center">
            <div className="relative min-w-0 flex-1">
              <Input
                aria-label="搜索城市"
                placeholder="搜索城市或区县，如 广州、越秀、上海"
                value={searchQuery}
                onValueChange={setSearchQuery}
                isClearable
                onClear={() => { setSearchQuery(""); setSearchResults([]); setSearchError(""); }}
                size="sm"
                radius="full"
                startContent={
                  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="shrink-0 text-default-400">
                    <circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4.5 4.5" />
                  </svg>
                }
                className="min-w-0"
              />

              {searchQuery.trim() ? (
                <div className="absolute left-0 right-0 top-[calc(100%+6px)] z-40 overflow-hidden rounded-large border border-default-200 bg-content1 shadow-large">
                  {searching ? (
                    <p className="px-3.5 py-3 text-sm text-default-500">搜索中…</p>
                  ) : searchError ? (
                    <p className="px-3.5 py-3 text-sm text-danger">{searchError}</p>
                  ) : searchResults.length === 0 ? (
                    <p className="px-3.5 py-3 text-sm text-default-500">未找到匹配城市</p>
                  ) : (
                    <div className="flex max-h-80 flex-col overflow-auto p-1.5">
                      {searchResults.map((item) => (
                        <button
                          key={`${item.id}-${item.lat}-${item.lon}`}
                          type="button"
                          onClick={() => chooseLocation(item)}
                          className="flex items-center justify-between gap-3 rounded-medium px-3 py-2 text-left hover:bg-default-100"
                        >
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-medium">{item.name}</span>
                            <span className="block truncate text-xs text-default-500">
                              {[item.adm1, item.adm2, item.country].filter(Boolean).join(" · ")}
                            </span>
                          </span>
                          <span className="shrink-0 text-[11px] text-default-400">{item.tz}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="flat" radius="full" isLoading={locating} onPress={() => locate(false)} startContent={!locating ? <LocateIcon size={16} /> : undefined}>
                定位当前位置
              </Button>
              <div className="inline-flex rounded-full border border-default-200 bg-default-100 p-0.5" aria-label="温度单位">
                {(["c", "f"] as const).map((u) => (
                  <button
                    key={u}
                    type="button"
                    onClick={() => changeUnit(u)}
                    aria-pressed={unit === u}
                    className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${unit === u ? "bg-background text-foreground shadow-sm" : "text-default-500 hover:text-foreground"}`}
                  >
                    {u === "c" ? "°C" : "°F"}
                  </button>
                ))}
              </div>
              <Button size="sm" variant="flat" radius="full" isIconOnly aria-label="刷新天气" onPress={() => setReloadTick((v) => v + 1)}>
                <RefreshIcon size={16} />
              </Button>
            </div>
          </div>

          {geoNotice ? <p className="text-xs text-default-500">{geoNotice}</p> : null}

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {prefs.favorites.length > 0 ? <span className="text-default-400">收藏：</span> : null}
            {prefs.favorites.map((fav) => {
              const active = sameLocation(fav, location);
              return (
                <span key={`${fav.id}-${fav.lat}-${fav.lon}`} className={`inline-flex items-center overflow-hidden rounded-full border ${active ? "border-primary/40 bg-primary-50 dark:bg-primary-900/20" : "border-default-200 bg-background"}`}>
                  <button type="button" onClick={() => applyLocation(fav, false)} className={`px-3 py-1 ${active ? "font-medium text-primary" : "text-default-600 hover:text-foreground"}`}>
                    {fav.name}
                  </button>
                  <button
                    type="button"
                    aria-label={`移除收藏${fav.name}`}
                    onClick={() => {
                      updatePrefs({ ...prefs, favorites: prefs.favorites.filter((x) => !sameLocation(x, fav)) });
                    }}
                    className="px-1.5 py-1 text-default-400 hover:text-danger"
                  >
                    <CloseIcon size={12} />
                  </button>
                </span>
              );
            })}
            <span className="ml-1 text-default-400">热门：</span>
            {HOT_CITIES.slice(0, 5).map((city) => (
              <button
                key={city.id}
                type="button"
                onClick={() => chooseLocation(city)}
                className="rounded-full px-2 py-1 text-default-500 transition-colors hover:bg-default-100 hover:text-foreground"
              >
                {city.name}
              </button>
            ))}
          </div>
      </div>

      {loading && !overview ? <LoadingSkeleton /> : null}

      {error && !overview ? (
        <Alert
          color="danger"
          variant="flat"
          title="天气加载失败"
          description={
            <div className="flex flex-col items-start gap-2">
              <span>{error}</span>
              <Button size="sm" variant="flat" color="danger" onPress={() => setReloadTick((v) => v + 1)}>重试</Button>
            </div>
          }
        />
      ) : null}

      {overview && current ? (
        <>
          <Card className="relative overflow-hidden border border-default-200/80 bg-gradient-to-br from-sky-50 via-background to-indigo-50/60 shadow-none dark:from-sky-950/30 dark:via-background dark:to-indigo-950/25">
            <div className="pointer-events-none absolute -right-20 -top-24 h-64 w-64 rounded-full bg-sky-200/30 blur-3xl dark:bg-sky-500/10" />
            <CardBody className="relative gap-0 p-0">
              <div className="grid lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)]">
                <div className="flex flex-col justify-center gap-5 p-5 sm:p-6">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">{location.name}</h2>
                        <span className="rounded-full border border-default-200 bg-background/70 px-2.5 py-1 text-xs text-default-500">
                          {[location.adm1, location.country].filter(Boolean).join(" · ")}
                        </span>
                      </div>
                      <p className="mt-1.5 text-xs text-default-500">
                        {formatFullDateTime(overview.updatedAt, location.tz)} · 数据更新
                      </p>
                    </div>
                    <Button size="sm" variant="flat" radius="full" onPress={copySummary} startContent={<CopyIcon size={15} />}>
                      复制天气摘要
                    </Button>
                  </div>

                  <div className="flex items-center gap-4 sm:gap-5">
                    <WeatherIcon code={current.conditionCode} size={108} className="shrink-0 drop-shadow-sm" />
                    <div className="min-w-0">
                      <div className="flex items-end gap-3">
                        <span className="text-6xl font-semibold leading-none tracking-tight sm:text-7xl">{formatTemp(current.tempC, unit)}</span>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <span className="text-lg font-medium sm:text-xl">{current.conditionText}</span>
                        {overview.air ? <AQIBadge air={overview.air} /> : null}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-default-600">
                    <span>体感 <strong className="font-medium text-foreground">{formatTemp(current.feelsLikeC, unit)}</strong></span>
                    {today ? (
                      <span>今日 <strong className="font-medium text-foreground">{formatTemp(today.tempMinC, unit)} ~ {formatTemp(today.tempMaxC, unit)}</strong></span>
                    ) : null}
                    <span>{windSummary(current.wind)}</span>
                  </div>
                </div>

                <div className="border-t border-default-200/60 bg-background/35 p-4 sm:p-5 lg:border-l lg:border-t-0">
                  <div className="grid grid-cols-2 gap-2.5">
                    <MetricCell
                      icon={<MetricIcon name="humidity" />}
                      label="相对湿度"
                      value={`${Math.round(current.humidity)}%`}
                    />
                    <MetricCell
                      icon={<MetricIcon name="wind" />}
                      label="风向风速"
                      value={windCompassLabel(current.wind.compass)}
                      hint={`${current.wind.scale} 级 · ${formatSpeed(current.wind.speedMs)}`}
                    />
                    <MetricCell
                      icon={<MetricIcon name="rain" />}
                      label="当前降水"
                      value={`${current.precipMm.toFixed(1)} mm`}
                    />
                    <MetricCell
                      icon={<MetricIcon name="pressure" />}
                      label="气压"
                      value={`${Math.round(current.pressureHpa)} hPa`}
                    />
                    <MetricCell
                      icon={<MetricIcon name="visibility" />}
                      label="能见度"
                      value={formatVisibility(current.visibilityM)}
                    />
                    <MetricCell
                      icon={<MetricIcon name="uv" />}
                      label="紫外线"
                      value={`${Math.round(current.uvIndex)}`}
                      hint={current.uvIndex >= 6 ? "较强，注意防护" : current.uvIndex >= 3 ? "中等" : "较弱"}
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 border-t border-default-200/60 bg-background/30 px-5 py-3 text-xs text-default-500 sm:grid-cols-4 sm:px-6">
                <span className="flex items-center gap-2">
                  <MetricIcon name="dew" size={15} />
                  露点 <strong className="ml-auto font-medium text-foreground">{formatTemp(current.dewPointC, unit)}</strong>
                </span>
                <span className="flex items-center gap-2">
                  <MetricIcon name="cloud" size={15} />
                  云量 <strong className="ml-auto font-medium text-foreground">{Math.round(current.cloudCover)}%</strong>
                </span>
                <span className="flex items-center gap-2">
                  <MetricIcon name="sun" size={15} />
                  日出 <strong className="ml-auto font-medium text-foreground">{today ? formatHour(today.sunrise, location.tz) : "—"}</strong>
                </span>
                <span className="flex items-center gap-2">
                  <MetricIcon name="sun" size={15} />
                  日落 <strong className="ml-auto font-medium text-foreground">{today ? formatHour(today.sunset, location.tz) : "—"}</strong>
                </span>
              </div>
            </CardBody>
          </Card>

          {overview.warnings.length > 0 ? (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2 px-1">
                <h3 className="flex items-center gap-1.5 text-sm font-semibold">
                  <WarningIcon size={16} />
                  气象预警
                  <span className="rounded-full bg-default-100 px-2 py-0.5 text-[11px] font-normal text-default-500">{overview.warnings.length}</span>
                </h3>
                {overview.warnings.length > 3 ? (
                  <Button size="sm" variant="light" radius="full" onPress={() => setShowAllWarnings((v) => !v)}>
                    {showAllWarnings ? "收起预警" : `展开全部 ${overview.warnings.length} 条`}
                  </Button>
                ) : null}
              </div>
              {visibleWarnings.map((warning, index) => (
                <WarningBanner key={warning.id || `${warning.event}-${index}`} warning={warning} tz={location.tz} />
              ))}
            </div>
          ) : null}

          <HourlyCard
            hours={dayHours}
            tz={location.tz}
            selectedLabel={selectedDayLabel}
            unit={unit}
          />

          <DailyForecast
            days={overview.daily}
            tz={location.tz}
            unit={unit}
            selectedDate={selectedDay?.date ?? ""}
            onSelect={setSelectedDate}
            expanded={showAllDays}
            onToggle={() => setShowAllDays((v) => !v)}
          />

          <div className="grid min-w-0 items-stretch gap-4 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
            <AirQualityCard air={overview.air} />
            <MinutelyCard
              location={location}
              data={minutely}
              loading={minutelyLoading}
              error={minutelyError}
              onLoad={loadMinutely}
            />
          </div>

          <LifeIndicesCard items={indices} loading={indicesLoading} />

          {allAttributions.length > 0 ? (
            <div className="flex flex-col gap-2 rounded-large border border-default-200/70 bg-default-50/60 px-4 py-3 text-xs leading-5 text-default-500 dark:bg-default-100/10">
              <AttributionRow items={allAttributions} />
            </div>
          ) : null}
        </>
      ) : null}

      <Accordion variant="bordered">
        <AccordionItem key="usage" aria-label="使用说明与数据来源" title="使用说明与数据来源">
          <div className="space-y-2 text-sm leading-6 text-default-500">
            <p>实时天气、逐小时预报、15 天预报、空气质量、官方天气预警、生活指数和分钟级降水来自和风天气 QWeather。天气数据存在模型误差，预警信息请以当地气象部门正式发布为准。</p>
            <p>浏览器只向 NiceTools 本站后端发送所选地点的经纬度；后端再请求和风天气。经纬度不写入数据库，也不记录在业务日志中。收藏、上次城市和温度单位保存在浏览器本地。</p>
            <p>首次打开且没有保存城市时，会尝试请求浏览器定位；未授权或定位失败时默认显示广州。城市搜索和经纬度定位均通过本站后端完成，前端不会接触和风天气密钥。</p>
            <p>分钟级降水仅支持中国区域，点击后才会加载；生活指数在打开页面时加载。月度调用额度有限，频繁刷新或切换城市可能触发限流。</p>
          </div>
        </AccordionItem>
      </Accordion>
    </div>
  );
}
