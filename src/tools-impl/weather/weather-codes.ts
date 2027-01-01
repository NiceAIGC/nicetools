export type WeatherKind =
  | "clear"
  | "partly"
  | "cloudy"
  | "overcast"
  | "rain"
  | "heavy-rain"
  | "thunder"
  | "snow"
  | "sleet"
  | "fog"
  | "haze"
  | "dust"
  | "hot"
  | "cold"
  | "unknown";

export function isNightCode(code: string): boolean {
  const n = Number(code);
  return Number.isFinite(n) && n >= 150 && n < 160;
}

export function conditionKind(code: string): WeatherKind {
  const n = Number(code);
  if (!Number.isFinite(n)) return "unknown";
  if (n === 100 || n === 150) return "clear";
  if ([101, 102, 103, 151, 152, 153].includes(n)) return "partly";
  if (n === 104) return "overcast";
  if ([302, 303, 304].includes(n)) return "thunder";
  if ([300, 301, 305, 306, 307, 308, 309, 310, 311, 312, 313, 314, 315, 316, 317, 318, 399].includes(n)) {
    return [306, 307, 308, 310, 311, 312, 316, 317, 318].includes(n) ? "heavy-rain" : "rain";
  }
  if ([400, 401, 402, 403, 407, 408, 409, 410, 499].includes(n)) return "snow";
  if ([404, 405, 406].includes(n)) return "sleet";
  if ([500, 501, 509, 510, 514, 515].includes(n)) return "fog";
  if ([502, 511, 512, 513].includes(n)) return "haze";
  if ([503, 504, 507, 508].includes(n)) return "dust";
  if (n === 900) return "hot";
  if (n === 901) return "cold";
  return "unknown";
}

const COMPASS: Record<string, string> = {
  n: "北风", nne: "北东北风", ne: "东北风", ene: "东东北风",
  e: "东风", ese: "东东南风", se: "东南风", sse: "南东南风",
  s: "南风", ssw: "南西南风", sw: "西南风", wsw: "西西南风",
  w: "西风", wnw: "西西北风", nw: "西北风", nnw: "北西北风",
  c: "静风",
};

export function windCompassLabel(compass: string): string {
  return COMPASS[compass.toLowerCase()] ?? (compass ? `${compass.toUpperCase()}风` : "风向未知");
}

const WARNING_COLORS: Record<string, string> = {
  blue: "蓝色",
  yellow: "黄色",
  orange: "橙色",
  red: "红色",
  white: "白色",
};

export function warningColorLabel(code: string): string {
  return WARNING_COLORS[code.toLowerCase()] ?? "气象";
}

export function warningTone(code: string): string {
  switch (code.toLowerCase()) {
    case "red":
      return "border-red-300 bg-red-50 text-red-950 dark:border-red-500/40 dark:bg-red-950/30 dark:text-red-100";
    case "orange":
      return "border-orange-300 bg-orange-50 text-orange-950 dark:border-orange-500/40 dark:bg-orange-950/30 dark:text-orange-100";
    case "yellow":
      return "border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-100";
    case "blue":
      return "border-sky-300 bg-sky-50 text-sky-950 dark:border-sky-500/40 dark:bg-sky-950/30 dark:text-sky-100";
    default:
      return "border-default-300 bg-default-100 text-foreground";
  }
}

export const LIFE_INDEX_ORDER = [
  "穿衣指数", "紫外线指数", "运动指数", "感冒指数", "洗车指数", "旅游指数",
  "晾晒指数", "过敏指数", "舒适度指数", "空气污染扩散条件指数", "钓鱼指数",
  "空调开启指数", "太阳镜指数", "化妆指数", "交通指数", "防晒指数",
];
