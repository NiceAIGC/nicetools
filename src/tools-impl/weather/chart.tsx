import type { HourlyWeather } from "./types";
import { formatHour, formatTemp } from "./format";

interface HourlyChartProps {
  hours: HourlyWeather[];
  tz: string;
  unit: "c" | "f";
  activeIndex: number;
  onActive: (index: number) => void;
}

export function HourlyChart({ hours, tz, unit, activeIndex, onActive }: HourlyChartProps) {
  const data = hours.slice(0, 24);
  if (data.length === 0) return null;

  const width = 980;
  const height = 258;
  const left = 54;
  const right = 952;
  const top = 34;
  const bottom = 194;
  const xLabelY = 234;
  const maxBarHeight = 70;
  const plotHeight = bottom - top;

  const temps = data.map((h) => h.tempC);
  let minT = Math.min(...temps);
  let maxT = Math.max(...temps);
  if (maxT - minT < 2) {
    minT -= 1;
    maxT += 1;
  } else {
    const pad = (maxT - minT) * 0.14;
    minT -= pad;
    maxT += pad;
  }

  const step = data.length > 1 ? (right - left) / (data.length - 1) : 0;
  const xAt = (i: number) => (data.length > 1 ? left + i * step : (left + right) / 2);
  const yAt = (temp: number) => bottom - ((temp - minT) / (maxT - minT)) * plotHeight;
  const hitWidth = data.length > 1 ? Math.max(16, step) : right - left;
  const active = Math.max(0, Math.min(activeIndex, data.length - 1));
  const labelEvery = data.length > 16 ? 3 : data.length > 8 ? 2 : 1;

  const points = data.map((h, i) => `${xAt(i).toFixed(1)},${yAt(h.tempC).toFixed(1)}`).join(" ");
  const linePath = `M ${points.replace(/ /g, " L ")}`;
  const areaPath = `${linePath} L ${xAt(data.length - 1).toFixed(1)} ${bottom} L ${xAt(0).toFixed(1)} ${bottom} Z`;
  const ticks = Array.from({ length: 4 }, (_, i) => maxT - ((maxT - minT) * i) / 3);
  const hasRain = data.some((h) => h.precipProbability > 0);

  return (
    <div className="overflow-x-auto pb-1">
      <svg
        role="img"
        aria-label={`逐小时温度曲线与降水概率，${data.length} 小时`}
        viewBox={`0 0 ${width} ${height}`}
        className="h-auto w-full min-w-[760px]"
      >
        <defs>
          <linearGradient id="weather-temp-area" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#38BDF8" stopOpacity="0.01" />
          </linearGradient>
          <linearGradient id="weather-rain-bar" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.34" />
            <stop offset="100%" stopColor="#60A5FA" stopOpacity="0.16" />
          </linearGradient>
        </defs>

        <text x={left} y={16} className="fill-default-500" fontSize="11">
          气温（{unit === "c" ? "°C" : "°F"}）
        </text>
        <circle cx={right - 124} cy={12.5} r="4" fill="#38BDF8" fillOpacity="0.35" />
        <text x={right} y={16} className="fill-default-500" fontSize="11" textAnchor="end">
          降水概率（%）
        </text>

        {hasRain ? (
          <g>
            {data.map((h, i) => {
              const pct = Math.max(0, Math.min(100, Math.round(h.precipProbability)));
              if (pct <= 0) return null;
              const barHeight = Math.max(8, (pct / 100) * maxBarHeight);
              return (
                <g key={`${h.time}-rain`}>
                  <rect
                    x={xAt(i) - 8}
                    y={bottom - barHeight}
                    width="16"
                    height={barHeight}
                    rx="3"
                    fill="url(#weather-rain-bar)"
                  />
                  <text x={xAt(i)} y={bottom - barHeight - 4} fill="#0284C7" fontSize="9.5" fontWeight="600" textAnchor="middle">
                    {pct}%
                  </text>
                </g>
              );
            })}
          </g>
        ) : null}

        <g className="text-default-200">
          {ticks.map((tick, i) => (
            <g key={i}>
              <line
                x1={left}
                x2={right}
                y1={yAt(tick)}
                y2={yAt(tick)}
                stroke="currentColor"
                strokeWidth="1"
                strokeDasharray="3 5"
              />
              <text x={left - 10} y={yAt(tick) + 4} fill="currentColor" className="text-default-400" fontSize="10.5" textAnchor="end">
                {formatTemp(tick, unit)}
              </text>
            </g>
          ))}
          <line x1={left} x2={right} y1={bottom} y2={bottom} stroke="currentColor" strokeWidth="1" />
        </g>

        <path d={areaPath} fill="url(#weather-temp-area)" />
        <path d={linePath} fill="none" stroke="#0EA5E9" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />

        <g>
          <line
            x1={xAt(active)}
            x2={xAt(active)}
            y1={top - 4}
            y2={bottom}
            stroke="#0EA5E9"
            strokeOpacity="0.35"
            strokeWidth="1"
            strokeDasharray="4 4"
          />
          {data.map((h, i) => (
            <circle
              key={`${h.time}-dot`}
              cx={xAt(i)}
              cy={yAt(h.tempC)}
              r={i === active ? 5.2 : 3.3}
              fill="#FFFFFF"
              stroke="#0EA5E9"
              strokeWidth={i === active ? 2.6 : 2}
            />
          ))}
        </g>

        <g className="fill-sky-700 dark:fill-sky-300">
          {data.map((h, i) => (
            <text key={`${h.time}-temp`} x={xAt(i)} y={yAt(h.tempC) - 9} fill="currentColor" fontSize="10.5" fontWeight={i === active ? 700 : 550} textAnchor="middle">
              {formatTemp(h.tempC, unit)}
            </text>
          ))}
        </g>

        <g className="fill-default-500">
          {data.map((h, i) => {
            const show = i % labelEvery === 0 || i === data.length - 1 || i === active;
            if (!show) return null;
            return (
              <text key={`${h.time}-label`} x={xAt(i)} y={xLabelY} fill="currentColor" fontSize="10.5" fontWeight={i === active ? 700 : 400} textAnchor="middle">
                {formatHour(h.time, tz)}
              </text>
            );
          })}
        </g>

        <g>
          {data.map((h, i) => (
            <rect
              key={`${h.time}-hit`}
              x={xAt(i) - hitWidth / 2}
              y={0}
              width={hitWidth}
              height={height}
              fill="transparent"
              style={{ cursor: "pointer" }}
              onMouseEnter={() => onActive(i)}
              onFocus={() => onActive(i)}
              onClick={() => onActive(i)}
            />
          ))}
        </g>
      </svg>
    </div>
  );
}
