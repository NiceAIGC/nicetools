import { conditionKind, isNightCode, type WeatherKind } from "./weather-codes";

function Sun({ x = 32, y = 32, r = 12, color = "#FBBF24", stroke = "#F59E0B" }: { x?: number; y?: number; r?: number; color?: string; stroke?: string }) {
  return (
    <g>
      <circle cx={x} cy={y} r={r} fill={color} stroke={stroke} strokeWidth="2" />
      <g stroke={stroke} strokeWidth="2.4" strokeLinecap="round">
        <path d={`M${x} ${y - r - 6}v5`} />
        <path d={`M${x} ${y + r + 1}v5`} />
        <path d={`M${x - r - 6} ${y}h5`} />
        <path d={`M${x + r + 1} ${y}h5`} />
        <path d={`M${x - r - 4} ${y - r - 4}l3.5 3.5`} />
        <path d={`M${x + r + 0.5} ${y - r - 4}l-3.5 3.5`} />
        <path d={`M${x - r - 4} ${y + r + 4}l3.5-3.5`} />
        <path d={`M${x + r + 0.5} ${y + r + 4}l-3.5-3.5`} />
      </g>
    </g>
  );
}

function Cloud({ x = 0, y = 0, fill = "#FFFFFF", stroke = "#38BDF8", dark = false }: { x?: number; y?: number; fill?: string; stroke?: string; dark?: boolean }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <path
        d="M17 46h30a9 9 0 0 0 1.4-17.9A15 15 0 0 0 20 23.2 11.5 11.5 0 0 0 17 46Z"
        fill={fill}
        stroke={stroke}
        strokeWidth="2.2"
        strokeLinejoin="round"
      />
      {dark ? <path d="M21 32c4-4 10-5 16-2" fill="none" stroke="#94A3B8" strokeWidth="2" strokeLinecap="round" /> : null}
    </g>
  );
}

function RainDrops({ count = 3, color = "#2563EB" }: { count?: number; color?: string }) {
  const xs = count === 3 ? [23, 33, 43] : [19, 27, 35, 43, 51];
  return (
    <g stroke={color} strokeWidth="2.6" strokeLinecap="round">
      {xs.map((x, i) => (
        <path key={x} d={`M${x} ${50 + (i % 2)}l-2 6`} />
      ))}
    </g>
  );
}

function SnowFlakes({ color = "#38BDF8" }: { color?: string }) {
  return (
    <g stroke={color} strokeWidth="2.2" strokeLinecap="round">
      <g transform="translate(23 54)">
        <path d="M0-4V4M-3.5-2 3.5 2M3.5-2-3.5 2" />
      </g>
      <g transform="translate(33 56)">
        <path d="M0-4V4M-3.5-2 3.5 2M3.5-2-3.5 2" />
      </g>
      <g transform="translate(43 54)">
        <path d="M0-4V4M-3.5-2 3.5 2M3.5-2-3.5 2" />
      </g>
    </g>
  );
}

function HazeLines({ color = "#94A3B8" }: { color?: string }) {
  return (
    <g stroke={color} strokeWidth="2.4" strokeLinecap="round">
      <path d="M13 48h38M16 54h30M21 60h20" />
    </g>
  );
}

function KindIcon({ kind, night }: { kind: WeatherKind; night: boolean }) {
  switch (kind) {
    case "clear":
      if (night) {
        return (
          <>
            <path d="M40 12a22 22 0 1 0 13 33 18 18 0 0 1-13-33Z" fill="#FDE68A" stroke="#F59E0B" strokeWidth="2.2" strokeLinejoin="round" />
            <g fill="#FBBF24">
              <circle cx="17" cy="17" r="2" />
              <circle cx="25" cy="10" r="1.4" />
              <circle cx="12" cy="29" r="1.3" />
            </g>
          </>
        );
      }
      return <Sun r={14} />;
    case "partly":
      return (
        <>
          <Sun x={23} y={22} r={9} />
          <Cloud x={8} y={10} />
        </>
      );
    case "cloudy":
      return (
        <>
          <Cloud x={-2} y={-1} stroke="#60A5FA" />
          <Cloud x={10} y={10} />
        </>
      );
    case "overcast":
      return (
        <>
          <Cloud x={-2} y={-3} fill="#E2E8F0" stroke="#94A3B8" dark />
          <Cloud x={10} y={10} fill="#F1F5F9" stroke="#64748B" dark />
        </>
      );
    case "rain":
      return <><Cloud y={0} /><RainDrops count={3} /></>;
    case "heavy-rain":
      return <><Cloud y={-2} fill="#E2E8F0" stroke="#2563EB" /><RainDrops count={5} color="#1D4ED8" /></>;
    case "thunder":
      return (
        <>
          <Cloud y={-2} fill="#E2E8F0" stroke="#64748B" dark />
          <path d="m34 44-8 12h7l-4 11 13-15h-7l5-8Z" fill="#FACC15" stroke="#CA8A04" strokeWidth="1.8" strokeLinejoin="round" />
        </>
      );
    case "snow":
      return <><Cloud y={-2} fill="#F0F9FF" stroke="#60A5FA" /><SnowFlakes /></>;
    case "sleet":
      return (
        <>
          <Cloud y={-2} fill="#F0F9FF" stroke="#60A5FA" />
          <RainDrops count={3} />
          <circle cx="48" cy="55" r="2" fill="#38BDF8" />
        </>
      );
    case "fog":
      return <><Cloud y={-4} fill="#F1F5F9" stroke="#94A3B8" dark /><HazeLines /></>;
    case "haze":
      return <><Sun x={32} y={25} r={11} color="#FCD34D" stroke="#D97706" /><HazeLines color="#A16207" /></>;
    case "dust":
      return (
        <>
          <g stroke="#D97706" strokeWidth="2.4" strokeLinecap="round">
            <path d="M12 25h28a5 5 0 1 0-4-8" />
            <path d="M10 37h40a5 5 0 1 1-4 8" />
            <path d="M16 49h24" />
          </g>
          <g fill="#F59E0B">
            <circle cx="48" cy="20" r="2" />
            <circle cx="17" cy="43" r="1.6" />
          </g>
        </>
      );
    case "hot":
      return <Sun x={32} y={32} r={15} color="#FB7185" stroke="#E11D48" />;
    case "cold":
      return (
        <g stroke="#0EA5E9" strokeWidth="2.6" strokeLinecap="round" fill="none">
          <path d="M32 8v48M11 20l42 24M53 20 11 44" />
          <path d="m25 14 7 6 7-6M25 50l7-6 7 6M16 27l9 1-2-9M48 37l-9-1 2 9M48 27l-9 1 2-9M16 37l9-1-2 9" />
        </g>
      );
    default:
      return <Cloud y={4} />;
  }
}

export function WeatherIcon({ code, size = 48, className }: { code: string; size?: number; className?: string }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 64 64" className={className}>
      <KindIcon kind={conditionKind(code)} night={isNightCode(code)} />
    </svg>
  );
}

type MetricName = "humidity" | "wind" | "pressure" | "visibility" | "sun" | "uv" | "cloud" | "dew" | "rain" | "clock";

export function MetricIcon({ name, size = 18, className }: { name: MetricName; size?: number; className?: string }) {
  const common = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" className={className} {...common}>
      {name === "humidity" && <><path d="M12 3.5S6.5 9.4 6.5 13.4a5.5 5.5 0 0 0 11 0C17.5 9.4 12 3.5 12 3.5Z" /><path d="M9.5 14.5c.3 1.5 1.3 2.3 2.7 2.5" /></>}
      {name === "wind" && <><path d="M3 8h11a3 3 0 1 0-3-3" /><path d="M3 12h16a3 3 0 1 1-3 3" /><path d="M3 16h8" /></>}
      {name === "pressure" && <><circle cx="12" cy="12" r="8" /><path d="M12 12 16 8M12 12v-1.5" /></>}
      {name === "visibility" && <><path d="M2.5 12s3.5-5.5 9.5-5.5S21.5 12 21.5 12s-3.5 5.5-9.5 5.5S2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="2.4" /></>}
      {name === "sun" && <><circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" /></>}
      {name === "uv" && <><circle cx="12" cy="12" r="3" /><path d="M12 4v1.5M12 18.5V20M4 12h1.5M18.5 12H20M6.3 6.3l1.1 1.1M16.6 16.6l1.1 1.1M6.3 17.7l1.1-1.1M16.6 7.4l1.1-1.1" /></>}
      {name === "cloud" && <path d="M7 18h10a3.5 3.5 0 0 0 .5-7 5.5 5.5 0 0 0-10.4-1.7A4.4 4.4 0 0 0 7 18Z" />}
      {name === "dew" && <><path d="M12 3.5S7 8.8 7 12.5a5 5 0 0 0 10 0C17 8.8 12 3.5 12 3.5Z" /><path d="M12 16.5h6M15 14l3 2.5-3 2.5" /></>}
      {name === "rain" && <><path d="M7 14.5h10a3.5 3.5 0 0 0 .5-7 5.5 5.5 0 0 0-10.4-1.7A4.4 4.4 0 0 0 7 14.5Z" /><path d="m9 17-1 3M13 17l-1 3M17 17l-1 3" /></>}
      {name === "clock" && <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>}
    </svg>
  );
}

export function LocateIcon({ size = 18 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="3" />
      <circle cx="12" cy="12" r="7.5" />
      <path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22" />
    </svg>
  );
}

export function RefreshIcon({ size = 18 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 11a8 8 0 0 0-14.5-4.3L4 8" />
      <path d="M4 4v4h4" />
      <path d="M4 13a8 8 0 0 0 14.5 4.3L20 16" />
      <path d="M20 20v-4h-4" />
    </svg>
  );
}

export function WarningIcon({ size = 18 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3.2 21 19.5H3L12 3.2Z" />
      <path d="M12 9v4.5M12 17h.01" />
    </svg>
  );
}

export function CopyIcon({ size = 16 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="8" y="8" width="11" height="11" rx="2" />
      <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
    </svg>
  );
}
