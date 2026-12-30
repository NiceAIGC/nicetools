import { HolidayUtil, Lunar, LunarYear, Solar } from "lunar-typescript";

export const MIN_YEAR = 1900;
export const MAX_YEAR = 2100;
export const WEEK_LABELS = ["日", "一", "二", "三", "四", "五", "六"];
export const WEEK_FULL_LABELS = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];

export type DateParts = { year: number; month: number; day: number };
export type WeekStart = 0 | 1;

export type HolidayInfo = {
  name: string;
  work: boolean;
  target: string;
};

export type CalendarDay = {
  key: string;
  year: number;
  month: number;
  day: number;
  week: number;
  isWeekend: boolean;
  lunarMonth: string;
  lunarDay: string;
  lunarDayLabel: string;
  solarTerm: string;
  solarFestivals: string[];
  lunarFestivals: string[];
  otherFestivals: string[];
  festivalLabels: string[];
  subLabel: string;
  subTone: "term" | "festival" | "lunarMonth" | "lunar";
  holiday?: HolidayInfo;
};

export type SolarTermInfo = {
  name: string;
  dateKey: string;
  dateText: string;
  daysAfter: number;
};

export type LunarMonthOption = {
  value: string;
  month: number;
  leap: boolean;
  label: string;
  dayCount: number;
};

export type LunarDateParts = {
  year: number;
  month: number;
  leap: boolean;
  day: number;
  monthLabel: string;
  dayLabel: string;
};

export type DayDetail = CalendarDay & {
  dateText: string;
  weekdayText: string;
  lunarText: string;
  lunarYearGanZhi: string;
  zodiac: string;
  constellation: string;
  ganZhi: {
    year: string;
    month: string;
    day: string;
  };
  naYin: {
    year: string;
    month: string;
    day: string;
  };
  xunKong: string;
  tianShen: string;
  tianShenType: string;
  tianShenLuck: string;
  zhiXing: string;
  xiu: string;
  xiuLuck: string;
  xiuSong: string;
  yi: string[];
  ji: string[];
  jiShen: string[];
  xiongSha: string[];
  chongDesc: string;
  sha: string;
  tai: string;
  pengZuGan: string;
  pengZuZhi: string;
  yueXiang: string;
  positions: Array<{ label: string; value: string }>;
  nextTerm: SolarTermInfo | null;
  dayOfYear: number;
  daysInYear: number;
};

const DAY_MS = 86_400_000;
const LUNAR_MONTH_NAMES = ["正月", "二月", "三月", "四月", "五月", "六月", "七月", "八月", "九月", "十月", "冬月", "腊月"];
const LUNAR_DAY_NAMES = [
  "初一", "初二", "初三", "初四", "初五", "初六", "初七", "初八", "初九", "初十",
  "十一", "十二", "十三", "十四", "十五", "十六", "十七", "十八", "十九", "二十",
  "廿一", "廿二", "廿三", "廿四", "廿五", "廿六", "廿七", "廿八", "廿九", "三十",
];
const dayCache = new Map<string, CalendarDay>();
const monthTermsCache = new Map<string, SolarTermInfo[]>();
const lunarMonthCache = new Map<number, LunarMonthOption[]>();

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function formatDateKey(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}`;
}

export function parseDateKey(key: string): DateParts | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return isValidDateParts({ year, month, day }) ? { year, month, day } : null;
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  const days = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return days[month - 1] ?? 30;
}

export function isValidDateParts(parts: DateParts): boolean {
  if (!Number.isInteger(parts.year) || !Number.isInteger(parts.month) || !Number.isInteger(parts.day)) {
    return false;
  }
  return (
    parts.year >= MIN_YEAR &&
    parts.year <= MAX_YEAR &&
    parts.month >= 1 &&
    parts.month <= 12 &&
    parts.day >= 1 &&
    parts.day <= daysInMonth(parts.year, parts.month)
  );
}

export function todayParts(): DateParts {
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
}

export function clampYear(year: number): number {
  return Math.min(MAX_YEAR, Math.max(MIN_YEAR, Math.trunc(year)));
}

export function clampDate(parts: DateParts): DateParts {
  const year = clampYear(parts.year);
  const month = Math.min(12, Math.max(1, Math.trunc(parts.month)));
  const day = Math.min(daysInMonth(year, month), Math.max(1, Math.trunc(parts.day)));
  return { year, month, day };
}

function dateSerial(parts: DateParts): number {
  return Math.floor(Date.UTC(parts.year, parts.month - 1, parts.day) / DAY_MS);
}

export function addDays(parts: DateParts, delta: number): DateParts {
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + delta));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

export function addMonths(parts: DateParts, delta: number): DateParts {
  const first = new Date(Date.UTC(parts.year, parts.month - 1 + delta, 1));
  const year = clampYear(first.getUTCFullYear());
  const month = first.getUTCMonth() + 1;
  return { year, month, day: Math.min(parts.day, daysInMonth(year, month)) };
}

export function daysBetween(from: DateParts, to: DateParts): number {
  return dateSerial(to) - dateSerial(from);
}

export function dayOfYear(parts: DateParts): number {
  return dateSerial(parts) - dateSerial({ year: parts.year, month: 1, day: 1 }) + 1;
}

export function daysInYear(year: number): number {
  return isLeapYear(year) ? 366 : 365;
}

export function weekDayOf(parts: DateParts): number {
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
}

export function buildMonthMatrix(year: number, month: number, weekStart: WeekStart): DateParts[] {
  const firstWeekday = weekDayOf({ year, month, day: 1 });
  const offset = weekStart === 1 ? (firstWeekday + 6) % 7 : firstWeekday;
  const start = addDays({ year, month, day: 1 }, -offset);
  return Array.from({ length: 42 }, (_, index) => addDays(start, index));
}

function uniqueLabels(labels: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of labels) {
    const label = raw.trim();
    if (!label || seen.has(label)) continue;
    seen.add(label);
    result.push(label);
  }
  return result;
}

function holidayOf(year: number, month: number, day: number): HolidayInfo | undefined {
  const holiday = HolidayUtil.getHoliday(year, month, day);
  if (!holiday) return undefined;
  return {
    name: holiday.getName(),
    work: holiday.isWork(),
    target: holiday.getTarget(),
  };
}

export function getCalendarDay(year: number, month: number, day: number): CalendarDay {
  const key = formatDateKey(year, month, day);
  const cached = dayCache.get(key);
  if (cached) return cached;

  const solar = Solar.fromYmd(year, month, day);
  const lunar = solar.getLunar();
  const solarTerm = lunar.getJieQi() ?? "";
  const solarFestivals = uniqueLabels(solar.getFestivals());
  const lunarFestivals = uniqueLabels(lunar.getFestivals());
  const otherFestivals = uniqueLabels([...solar.getOtherFestivals(), ...lunar.getOtherFestivals()]);
  const festivalLabels = uniqueLabels([...solarFestivals, ...lunarFestivals]);
  const lunarMonth = lunar.getMonthInChinese();
  const lunarDay = lunar.getDayInChinese();
  const week = weekDayOf({ year, month, day });
  const isWeekend = week === 0 || week === 6;

  let subLabel = lunarDay;
  let subTone: CalendarDay["subTone"] = "lunar";
  if (solarTerm) {
    subLabel = solarTerm;
    subTone = "term";
  } else if (festivalLabels.length > 0) {
    subLabel = festivalLabels[0];
    subTone = "festival";
  } else if (lunar.getDay() === 1) {
    subLabel = `${lunarMonth}月`;
    subTone = "lunarMonth";
  }

  const info: CalendarDay = {
    key,
    year,
    month,
    day,
    week,
    isWeekend,
    lunarMonth,
    lunarDay,
    lunarDayLabel: lunarDay,
    solarTerm,
    solarFestivals,
    lunarFestivals,
    otherFestivals,
    festivalLabels,
    subLabel,
    subTone,
    holiday: holidayOf(year, month, day),
  };
  dayCache.set(key, info);
  return info;
}

export function scanSolarTerm(parts: DateParts, direction: 1 | -1): SolarTermInfo | null {
  const solar = Solar.fromYmd(parts.year, parts.month, parts.day);
  for (let offset = 1; offset <= 40; offset += 1) {
    const next = solar.nextDay(offset * direction);
    const term = next.getLunar().getJieQi();
    if (!term) continue;
    const year = next.getYear();
    const month = next.getMonth();
    const day = next.getDay();
    return {
      name: term,
      dateKey: formatDateKey(year, month, day),
      dateText: `${year}年${month}月${day}日`,
      daysAfter: offset * direction,
    };
  }
  return null;
}

export function getLunarMonthOptions(lunarYear: number): LunarMonthOption[] {
  if (lunarYear < MIN_YEAR || lunarYear > MAX_YEAR) return [];
  const cached = lunarMonthCache.get(lunarYear);
  if (cached) return cached;
  const options = LunarYear.fromYear(lunarYear).getMonthsInYear().map((monthInfo): LunarMonthOption => {
    const leap = monthInfo.isLeap();
    const month = Math.abs(monthInfo.getMonth());
    return {
      value: `${leap ? "L" : ""}${month}`,
      month,
      leap,
      label: `${leap ? "闰" : ""}${LUNAR_MONTH_NAMES[month - 1] ?? `${month}月`}`,
      dayCount: monthInfo.getDayCount(),
    };
  });
  lunarMonthCache.set(lunarYear, options);
  return options;
}

export function parseLunarMonthValue(value: string): { month: number; leap: boolean } | null {
  const match = /^(L?)(\d{1,2})$/.exec(value);
  if (!match) return null;
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  return { month, leap: match[1] === "L" };
}

export function lunarDayName(day: number): string {
  return LUNAR_DAY_NAMES[day - 1] ?? `${day}`;
}

export function getLunarDateParts(parts: DateParts): LunarDateParts {
  const lunar = Solar.fromYmd(parts.year, parts.month, parts.day).getLunar();
  const rawMonth = lunar.getMonth();
  const month = Math.abs(rawMonth);
  const leap = rawMonth < 0;
  return {
    year: lunar.getYear(),
    month,
    leap,
    day: lunar.getDay(),
    monthLabel: `${leap ? "闰" : ""}${lunar.getMonthInChinese()}月`,
    dayLabel: lunar.getDayInChinese(),
  };
}

export function solarFromLunar(lunarYear: number, month: number, leap: boolean, day: number): DateParts | null {
  const option = getLunarMonthOptions(lunarYear).find(item => item.month === month && item.leap === leap);
  if (!option || day < 1 || day > option.dayCount) return null;
  try {
    const solar = Lunar.fromYmd(lunarYear, leap ? -month : month, day).getSolar();
    const parts = { year: solar.getYear(), month: solar.getMonth(), day: solar.getDay() };
    return isValidDateParts(parts) ? parts : null;
  } catch {
    return null;
  }
}

export function getMonthSolarTerms(year: number, month: number): SolarTermInfo[] {
  const cacheKey = `${year}-${month}`;
  const cached = monthTermsCache.get(cacheKey);
  if (cached) return cached;

  const terms: SolarTermInfo[] = [];
  const total = daysInMonth(year, month);
  for (let day = 1; day <= total; day += 1) {
    const lunar = Solar.fromYmd(year, month, day).getLunar();
    const name = lunar.getJieQi();
    if (!name) continue;
    terms.push({
      name,
      dateKey: formatDateKey(year, month, day),
      dateText: `${year}年${month}月${day}日`,
      daysAfter: 0,
    });
  }
  monthTermsCache.set(cacheKey, terms);
  return terms;
}

export function getDayDetail(year: number, month: number, day: number): DayDetail {
  const dayInfo = getCalendarDay(year, month, day);
  const solar = Solar.fromYmd(year, month, day);
  const lunar = solar.getLunar();
  const xingZuo = solar.getXingZuo();
  const nextTerm = scanSolarTerm({ year, month, day }, 1);

  return {
    ...dayInfo,
    dateText: `${year}年${month}月${day}日`,
    weekdayText: WEEK_FULL_LABELS[dayInfo.week],
    lunarText: `农历${lunar.getYearInChinese()}年${lunar.getMonthInChinese()}月${lunar.getDayInChinese()}`,
    lunarYearGanZhi: lunar.getYearInGanZhi(),
    zodiac: lunar.getYearShengXiao(),
    constellation: xingZuo.endsWith("座") ? xingZuo : `${xingZuo}座`,
    ganZhi: {
      year: lunar.getYearInGanZhi(),
      month: lunar.getMonthInGanZhi(),
      day: lunar.getDayInGanZhi(),
    },
    naYin: {
      year: lunar.getYearNaYin(),
      month: lunar.getMonthNaYin(),
      day: lunar.getDayNaYin(),
    },
    xunKong: lunar.getDayXunKong(),
    tianShen: lunar.getDayTianShen(),
    tianShenType: lunar.getDayTianShenType(),
    tianShenLuck: lunar.getDayTianShenLuck(),
    zhiXing: lunar.getZhiXing(),
    xiu: lunar.getXiu(),
    xiuLuck: lunar.getXiuLuck(),
    xiuSong: lunar.getXiuSong(),
    yi: lunar.getDayYi(),
    ji: lunar.getDayJi(),
    jiShen: lunar.getDayJiShen(),
    xiongSha: lunar.getDayXiongSha(),
    chongDesc: lunar.getDayChongDesc(),
    sha: lunar.getDaySha(),
    tai: lunar.getDayPositionTai(),
    pengZuGan: lunar.getPengZuGan(),
    pengZuZhi: lunar.getPengZuZhi(),
    yueXiang: lunar.getYueXiang(),
    positions: [
      { label: "喜神", value: lunar.getDayPositionXiDesc() },
      { label: "福神", value: lunar.getDayPositionFuDesc() },
      { label: "财神", value: lunar.getDayPositionCaiDesc() },
      { label: "阳贵", value: lunar.getDayPositionYangGuiDesc() },
      { label: "阴贵", value: lunar.getDayPositionYinGuiDesc() },
    ],
    nextTerm,
    dayOfYear: dayOfYear({ year, month, day }),
    daysInYear: daysInYear(year),
  };
}

export function formatDistanceFromToday(target: DateParts, today: DateParts): string {
  const diff = daysBetween(today, target);
  if (diff === 0) return "今天";
  if (diff > 0) return `${diff} 天后`;
  return `${Math.abs(diff)} 天前`;
}
