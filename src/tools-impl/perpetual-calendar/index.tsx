import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type TouchEvent } from "react";
import {
  Accordion,
  AccordionItem,
  addToast,
  Button,
  Card,
  CardBody,
  Chip,
  Divider,
  Modal,
  ModalBody,
  ModalContent,
  ModalHeader,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Textarea,
  Tooltip,
} from "@heroui/react";
import { copyText } from "../../utils/copyText";
import {
  MAX_YEAR,
  MIN_YEAR,
  WEEK_LABELS,
  addDays,
  addMonths,
  buildMonthMatrix,
  clampDate,
  daysBetween,
  daysInMonth,
  formatDateKey,
  formatDistanceFromToday,
  getCalendarDay,
  getDayDetail,
  getLunarDateParts,
  getLunarMonthOptions,
  getMonthSolarTerms,
  isValidDateParts,
  lunarDayName,
  parseDateKey,
  parseLunarMonthValue,
  solarFromLunar,
  todayParts,
  weekDayOf,
  type CalendarDay,
  type DateParts,
  type DayDetail,
  type WeekStart,
} from "./calendar";

const MARKS_KEY = "nicetools.perpetual-calendar.marks.v2";
const LEGACY_MEMO_KEY = "nicetools.perpetual-calendar.memos";
const WEEK_START_KEY = "nicetools.perpetual-calendar.week-start.v2";
const MEMO_LIMIT = 1000;
const TAG_LIMIT = 16;
const TRIP_LIMIT = 24;

type ViewMode = "month" | "year";

type DayMark = {
  note?: string;
  tag?: string;
  trip?: string;
};

type Marks = Record<string, DayMark>;

type ScrollTarget = {
  year: number;
  month: number;
  nonce: number;
  smooth: boolean;
  offsetRows?: number;
};

type MonthRange = {
  start: number;
  end: number;
};

type YearRange = {
  start: number;
  end: number;
};

type YearScrollTarget = {
  year: number;
  month?: number;
  nonce: number;
  smooth: boolean;
};

type HoverPreview = {
  key: string;
  x: number;
  y: number;
};

type ContextMenuState = {
  key: string;
  x: number;
  y: number;
};

const TRIP_TONES = [
  "border-sky-300 bg-sky-50 text-sky-700 dark:border-sky-400/30 dark:bg-sky-400/10 dark:text-sky-300",
  "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-400/10 dark:text-emerald-300",
  "border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-300",
  "border-violet-300 bg-violet-50 text-violet-700 dark:border-violet-400/30 dark:bg-violet-400/10 dark:text-violet-300",
  "border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-400/30 dark:bg-rose-400/10 dark:text-rose-300",
  "border-cyan-300 bg-cyan-50 text-cyan-700 dark:border-cyan-400/30 dark:bg-cyan-400/10 dark:text-cyan-300",
] as const;

const KEY_FESTIVALS: Record<string, true> = {
  元旦: true,
  春节: true,
  元宵节: true,
  清明节: true,
  劳动节: true,
  端午节: true,
  七夕节: true,
  中秋节: true,
  国庆节: true,
  重阳节: true,
  腊八节: true,
  除夕: true,
};
const KEY_SOLAR_TERMS: Record<string, true> = {
  立春: true,
  清明: true,
  夏至: true,
  立秋: true,
  冬至: true,
};

const MIN_MONTH_SERIAL = MIN_YEAR * 12;
const MAX_MONTH_SERIAL = MAX_YEAR * 12 + 11;
const MONTH_RANGE_RADIUS = 12;
const YEAR_RANGE_RADIUS = 2;
const MONTH_TINTS = [
  "bg-sky-50/45 dark:bg-sky-400/[0.035]",
  "bg-amber-50/40 dark:bg-amber-400/[0.03]",
] as const;
const MONTH_WATERMARK_TINTS = [
  "text-sky-700/10 dark:text-sky-200/10",
  "text-amber-800/10 dark:text-amber-200/10",
] as const;

function monthSerial(year: number, month: number): number {
  return year * 12 + month - 1;
}

function monthFromSerial(serial: number): { year: number; month: number } {
  return { year: Math.floor(serial / 12), month: (serial % 12) + 1 };
}

function clampMonthSerial(serial: number): number {
  return Math.min(MAX_MONTH_SERIAL, Math.max(MIN_MONTH_SERIAL, serial));
}

function monthTintClass(month: number): string {
  return MONTH_TINTS[(month - 1) % MONTH_TINTS.length];
}

function monthWatermarkClass(month: number): string {
  return MONTH_WATERMARK_TINTS[(month - 1) % MONTH_WATERMARK_TINTS.length];
}

function centeredYearRange(year: number): YearRange {
  return {
    start: Math.max(MIN_YEAR, year - YEAR_RANGE_RADIUS),
    end: Math.min(MAX_YEAR, year + YEAR_RANGE_RADIUS),
  };
}

function centeredMonthRange(serial: number): MonthRange {
  const center = clampMonthSerial(serial);
  return {
    start: Math.max(MIN_MONTH_SERIAL, center - MONTH_RANGE_RADIUS),
    end: Math.min(MAX_MONTH_SERIAL, center + MONTH_RANGE_RADIUS),
  };
}

function normalizeMark(raw: unknown): DayMark | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;
  const mark: DayMark = {};
  if (typeof source.note === "string" && source.note.trim()) mark.note = source.note;
  if (typeof source.tag === "string" && source.tag.trim()) mark.tag = source.tag.trim().slice(0, TAG_LIMIT);
  if (typeof source.trip === "string" && source.trip.trim()) mark.trip = source.trip.trim().slice(0, TRIP_LIMIT);
  return Object.keys(mark).length > 0 ? mark : null;
}

function loadMarks(): Marks {
  try {
    const raw = localStorage.getItem(MARKS_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const result: Marks = {};
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
          if (!parseDateKey(key)) continue;
          const mark = normalizeMark(value);
          if (mark) result[key] = mark;
        }
        return result;
      }
    }
  } catch {
    // 读取失败时继续尝试旧版备忘格式。
  }

  try {
    const raw = localStorage.getItem(LEGACY_MEMO_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: Marks = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string" && value.trim() && parseDateKey(key)) {
        result[key] = { note: value };
      }
    }
    return result;
  } catch {
    return {};
  }
}

function markHasContent(mark: DayMark | undefined): boolean {
  return Boolean(mark && (mark.note?.trim() || mark.tag?.trim() || mark.trip?.trim()));
}

function tripToneClass(label: string): string {
  let hash = 0;
  for (let index = 0; index < label.length; index += 1) {
    hash = (hash * 31 + label.charCodeAt(index)) | 0;
  }
  return TRIP_TONES[Math.abs(hash) % TRIP_TONES.length];
}

function loadWeekStart(): WeekStart {
  try {
    return localStorage.getItem(WEEK_START_KEY) === "1" ? 1 : 0;
  } catch {
    return 0;
  }
}

function ChevronIcon({ direction, double = false }: { direction: "left" | "right"; double?: boolean }) {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      {direction === "left" ? (
        <>
          <path d="m15 18-6-6 6-6" />
          {double && <path d="m8 18-6-6 6-6" />}
        </>
      ) : (
        <>
          <path d="m9 18 6-6-6-6" />
          {double && <path d="m16 18 6-6-6-6" />}
        </>
      )}
    </svg>
  );
}

type FestivalHighlight = {
  key: string;
  label: string;
  lunar: string;
  month: number;
  day: number;
};

function getYearHighlights(year: number): FestivalHighlight[] {
  const result: FestivalHighlight[] = [];
  const seen = new Set<string>();
  for (let month = 1; month <= 12; month += 1) {
    const total = daysInMonth(year, month);
    for (let day = 1; day <= total; day += 1) {
      const info = getCalendarDay(year, month, day);
      const labels: string[] = [];
      for (const festival of info.festivalLabels) {
        if (KEY_FESTIVALS[festival]) labels.push(festival);
      }
      if (info.solarTerm && KEY_SOLAR_TERMS[info.solarTerm]) {
        const term = info.solarTerm;
        const duplicate = labels.some(label => label.includes(term) || term.includes(label.replace(/节$/, "")));
        if (!duplicate) labels.push(term);
      }
      for (const label of labels) {
        const id = `${info.key}-${label}`;
        if (seen.has(id)) continue;
        seen.add(id);
        const lunar = getLunarDateParts({ year, month, day });
        result.push({
          key: info.key,
          label,
          lunar: `${lunar.monthLabel}${lunar.dayLabel}`,
          month,
          day,
        });
      }
    }
  }
  return result;
}

function isDateInRange(parts: DateParts): boolean {
  return parts.year >= MIN_YEAR && parts.year <= MAX_YEAR;
}

function subToneClass(tone: CalendarDay["subTone"]): string {
  if (tone === "term") return "text-success-700 dark:text-success-300";
  if (tone === "festival") return "text-primary-600 dark:text-primary-300";
  if (tone === "lunarMonth") return "font-medium text-primary";
  return "text-default-500";
}

function buildSummary(detail: DayDetail, selected: DateParts, today: DateParts, memo: string): string {
  const lines = [
    `${detail.dateText} ${detail.weekdayText}`,
    detail.lunarText,
    `干支：${detail.ganZhi.year}年 ${detail.ganZhi.month}月 ${detail.ganZhi.day}日`,
    `生肖：${detail.zodiac} · 星座：${detail.constellation}`,
    `距今天：${formatDistanceFromToday(selected, today)} · 本年第 ${detail.dayOfYear} 天`,
  ];
  if (detail.solarTerm) lines.push(`节气：${detail.solarTerm}`);
  if (detail.festivalLabels.length) lines.push(`节日：${detail.festivalLabels.join("、")}`);
  if (detail.holiday) lines.push(`节假日：${detail.holiday.name}（${detail.holiday.work ? "调休上班" : "休息"}）`);
  lines.push(`宜：${detail.yi.join("、") || "无"}`);
  lines.push(`忌：${detail.ji.join("、") || "无"}`);
  if (detail.nextTerm) lines.push(`下一节气：${detail.nextTerm.name}（${detail.nextTerm.dateText}）`);
  if (memo.trim()) lines.push(`备忘：${memo.trim()}`);
  return lines.join("\n");
}

function CalendarIcon() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4.5" width="18" height="16.5" rx="2.5" />
      <path d="M3.8 9.2h16.4M8 2.8v3.4M16 2.8v3.4" />
      <rect x="7" y="12" width="4" height="3" rx="1" fill="currentColor" stroke="none" opacity="0.65" />
      <rect x="13" y="12" width="4" height="3" rx="1" fill="currentColor" stroke="none" opacity="0.35" />
    </svg>
  );
}

function YearViewIcon() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.8" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.8" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.8" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.8" />
    </svg>
  );
}

function ChevronDownIcon() {
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

function MapPinIcon() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" />
      <circle cx="12" cy="10" r="2.4" />
    </svg>
  );
}

function TodayIcon() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4.5" width="18" height="16.5" rx="2.5" />
      <path d="M3.8 9.2h16.4M8 2.8v3.4M16 2.8v3.4M8.5 15l2.4 2.4 4.7-5" />
    </svg>
  );
}

function CalculatorIcon() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="4" y="2.8" width="16" height="18.4" rx="2.4" />
      <rect x="7" y="6" width="10" height="3.5" rx="1" />
      <path d="M8.4 13h.01M12 13h.01M15.6 13h.01M8.4 17h.01M12 17h.01M15.6 17h.01" />
    </svg>
  );
}

type ContinuousWeek = {
  key: string;
  days: DateParts[];
  anchorSerial?: number;
};

function buildContinuousWeeks(range: MonthRange, weekStart: WeekStart): ContinuousWeek[] {
  const startParts = monthFromSerial(range.start);
  const endParts = monthFromSerial(range.end);
  const first = { year: startParts.year, month: startParts.month, day: 1 };
  const last = { year: endParts.year, month: endParts.month, day: daysInMonth(endParts.year, endParts.month) };
  const firstWeekday = weekDayOf(first);
  const lead = weekStart === 1 ? (firstWeekday + 6) % 7 : firstWeekday;
  const cursorStart = addDays(first, -lead);
  const lastWeekday = weekDayOf(last);
  const lastIndex = weekStart === 1 ? (lastWeekday + 6) % 7 : lastWeekday;
  const cursorEnd = addDays(last, 6 - lastIndex);
  const weeks: ContinuousWeek[] = [];
  let cursor = cursorStart;
  while (daysBetween(cursor, cursorEnd) >= 0) {
    const days: DateParts[] = [];
    for (let index = 0; index < 7; index += 1) days.push(addDays(cursor, index));
    const firstDay = days.find(day => day.day === 1 && isValidDateParts(day));
    const firstSerial = firstDay ? monthSerial(firstDay.year, firstDay.month) : null;
    weeks.push({
      key: formatDateKey(days[0].year, days[0].month, days[0].day),
      days,
      anchorSerial: firstSerial !== null && firstSerial >= range.start && firstSerial <= range.end ? firstSerial : undefined,
    });
    cursor = addDays(cursor, 7);
  }
  return weeks;
}

function ContinuousCalendar({
  initialYear,
  initialMonth,
  selectedKey,
  todayKey,
  weekStart,
  marks,
  tripMode,
  tripSelection,
  scrollTarget,
  onSelect,
  onToggleTripSelection,
  onVisibleMonthChange,
  onSwipeMonth,
  onKeyDown,
  onDateContextMenu,
  onDateHoverStart,
  onDateHoverMove,
  onDateHoverEnd,
}: {
  initialYear: number;
  initialMonth: number;
  selectedKey: string;
  todayKey: string;
  weekStart: WeekStart;
  marks: Marks;
  tripMode: boolean;
  tripSelection: Set<string>;
  scrollTarget: ScrollTarget;
  onSelect: (parts: DateParts) => void;
  onToggleTripSelection: (key: string) => void;
  onVisibleMonthChange: (year: number, month: number) => void;
  onSwipeMonth: (delta: number) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  onDateContextMenu: (key: string, event: ReactMouseEvent<HTMLButtonElement>) => void;
  onDateHoverStart: (key: string, event: ReactMouseEvent<HTMLButtonElement>) => void;
  onDateHoverMove: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  onDateHoverEnd: () => void;
}) {
  const [range, setRange] = useState<MonthRange>(() => centeredMonthRange(monthSerial(initialYear, initialMonth)));
  const rangeRef = useRef(range);
  rangeRef.current = range;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pendingTargetRef = useRef<{ serial: number; smooth: boolean; offsetRows: number } | null>(null);
  const pendingRestoreRef = useRef<{ serial: number; offset: number } | null>(null);
  const firstTargetRef = useRef(true);
  const rafRef = useRef<number | null>(null);
  const wheelRafRef = useRef<number | null>(null);
  const wheelTargetRef = useRef<number | null>(null);
  const lastWheelAtRef = useRef(0);
  const lastWheelFrameAtRef = useRef(0);
  const lastVisibleRef = useRef<number | null>(null);
  const smoothUnlockRef = useRef<number | null>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const weekOrder = weekStart === 1 ? [1, 2, 3, 4, 5, 6, 0] : [0, 1, 2, 3, 4, 5, 6];
  const weeks = useMemo(() => buildContinuousWeeks(range, weekStart), [range, weekStart]);

  const getMonthNode = useCallback((serial: number): HTMLElement | null => {
    return containerRef.current?.querySelector<HTMLElement>(`[data-serial="${serial}"]`) ?? null;
  }, []);

  const contentTopOf = useCallback((container: HTMLDivElement, node: HTMLElement): number => {
    return container.scrollTop + node.getBoundingClientRect().top - container.getBoundingClientRect().top;
  }, []);

  const scrollTopOfNode = useCallback((container: HTMLDivElement, node: HTMLElement): number => {
    const headerHeight = container.querySelector<HTMLElement>("[data-weekday-header]")?.offsetHeight ?? 0;
    return Math.max(0, contentTopOf(container, node) - headerHeight);
  }, [contentTopOf]);

  const rowHeightOf = useCallback((container: HTMLDivElement): number => {
    return container.querySelector<HTMLElement>('[role="row"]')?.getBoundingClientRect().height ?? 84;
  }, []);

  const stopWheelAnimation = useCallback((): void => {
    wheelTargetRef.current = null;
    if (wheelRafRef.current !== null) {
      cancelAnimationFrame(wheelRafRef.current);
      wheelRafRef.current = null;
    }
  }, []);

  const animateWheel = useCallback((): void => {
    lastWheelFrameAtRef.current = performance.now();
    const step = (now: number): void => {
      const container = containerRef.current;
      const target = wheelTargetRef.current;
      if (!container || target === null) {
        wheelRafRef.current = null;
        return;
      }
      const nowMs = performance.now();
      const dt = Math.min(48, Math.max(8, now - lastWheelFrameAtRef.current));
      lastWheelFrameAtRef.current = nowMs;
      const diff = target - container.scrollTop;
      if (Math.abs(diff) < 0.35 || nowMs - lastWheelAtRef.current > 800) {
        container.scrollTop = target;
        wheelTargetRef.current = null;
        wheelRafRef.current = null;
        return;
      }
      const factor = 1 - Math.exp(-dt / 112);
      container.scrollTop += diff * factor;
      wheelRafRef.current = requestAnimationFrame(step);
    };
    wheelRafRef.current = requestAnimationFrame(step);
  }, []);

  const scrollToSerial = useCallback((serial: number, smooth: boolean, offsetRows = 0): void => {
    const container = containerRef.current;
    const node = getMonthNode(serial);
    if (!container || !node) return;
    stopWheelAnimation();
    const max = Math.max(0, container.scrollHeight - container.clientHeight);
    const top = Math.max(0, Math.min(max, scrollTopOfNode(container, node) - rowHeightOf(container) * Math.max(0, offsetRows)));
    if (smooth) container.scrollTo({ top, behavior: "smooth" });
    else container.scrollTop = top;
  }, [getMonthNode, rowHeightOf, scrollTopOfNode, stopWheelAnimation]);

  useLayoutEffect(() => {
    if (smoothUnlockRef.current !== null) {
      window.clearTimeout(smoothUnlockRef.current);
      smoothUnlockRef.current = null;
    }
    pendingTargetRef.current = null;
    const serial = clampMonthSerial(monthSerial(scrollTarget.year, scrollTarget.month));
    const smooth = firstTargetRef.current ? false : scrollTarget.smooth;
    const offsetRows = Math.max(0, scrollTarget.offsetRows ?? 0);
    firstTargetRef.current = false;
    stopWheelAnimation();
    const currentRange = rangeRef.current;
    const nearStart = serial - currentRange.start <= 2 && currentRange.start > MIN_MONTH_SERIAL;
    const nearEnd = currentRange.end - serial <= 2 && currentRange.end < MAX_MONTH_SERIAL;
    if (serial < currentRange.start || serial > currentRange.end || nearStart || nearEnd) {
      pendingTargetRef.current = { serial, smooth, offsetRows };
      setRange(centeredMonthRange(serial));
    } else {
      scrollToSerial(serial, smooth, offsetRows);
    }
  }, [scrollTarget, scrollToSerial, stopWheelAnimation]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const restore = pendingRestoreRef.current;
    if (restore) {
      pendingRestoreRef.current = null;
      const node = getMonthNode(restore.serial);
      if (node) {
        const previousScrollTop = container.scrollTop;
        const previousTarget = wheelTargetRef.current;
        const nextTop = contentTopOf(container, node) + restore.offset;
        container.scrollTop = Math.max(0, nextTop);
        // 范围重排后只保留一个滚轮步长的惯性，避免把边界动量带进新区间一路滚到 2100 年。
        if (previousTarget !== null) {
          const remaining = Math.max(-160, Math.min(160, previousTarget - previousScrollTop));
          const max = Math.max(0, container.scrollHeight - container.clientHeight);
          const nextTarget = Math.min(max, Math.max(0, container.scrollTop + remaining));
          if (Math.abs(nextTarget - container.scrollTop) < 0.6) {
            stopWheelAnimation();
          } else {
            wheelTargetRef.current = nextTarget;
            if (wheelRafRef.current === null) animateWheel();
          }
        }
      } else {
        stopWheelAnimation();
      }
      return;
    }
    const pending = pendingTargetRef.current;
    if (!pending) return;
    const node = getMonthNode(pending.serial);
    if (!node) {
      pendingTargetRef.current = null;
      return;
    }
    stopWheelAnimation();
    const max = Math.max(0, container.scrollHeight - container.clientHeight);
    const top = Math.max(0, Math.min(max, scrollTopOfNode(container, node) - rowHeightOf(container) * pending.offsetRows));
    if (pending.smooth) {
      container.scrollTo({ top, behavior: "smooth" });
      if (smoothUnlockRef.current !== null) window.clearTimeout(smoothUnlockRef.current);
      smoothUnlockRef.current = window.setTimeout(() => {
        smoothUnlockRef.current = null;
        pendingTargetRef.current = null;
        container.dispatchEvent(new Event("scroll"));
      }, 700);
    } else {
      pendingTargetRef.current = null;
      container.scrollTop = top;
    }
  }, [range.start, range.end, getMonthNode, contentTopOf, rowHeightOf, scrollTopOfNode, stopWheelAnimation, animateWheel]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const handleWheel = (event: WheelEvent): void => {
      if (event.ctrlKey) return;
      event.preventDefault();
      if (pendingTargetRef.current) {
        pendingTargetRef.current = null;
        if (smoothUnlockRef.current !== null) {
          window.clearTimeout(smoothUnlockRef.current);
          smoothUnlockRef.current = null;
        }
      }
      const max = Math.max(0, container.scrollHeight - container.clientHeight);
      const base = wheelTargetRef.current ?? container.scrollTop;
      let delta = event.deltaY;
      if (event.deltaMode === 1) delta *= 18;
      else if (event.deltaMode === 2) delta *= container.clientHeight;
      lastWheelAtRef.current = performance.now();
      wheelTargetRef.current = Math.min(max, Math.max(0, base + delta));
      if (wheelRafRef.current === null) animateWheel();
    };
    container.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      container.removeEventListener("wheel", handleWheel);
      stopWheelAnimation();
    };
  }, [animateWheel, stopWheelAnimation]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (smoothUnlockRef.current !== null) window.clearTimeout(smoothUnlockRef.current);
    };
  }, []);

  function handleScroll(): void {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      const container = containerRef.current;
      if (!container || pendingRestoreRef.current || pendingTargetRef.current) return;
      const currentRange = rangeRef.current;
      const nodes = Array.from(container.querySelectorAll<HTMLElement>("[data-serial]"));
      if (nodes.length === 0) return;
      let visible = currentRange.start;
      const threshold = container.scrollTop + rowHeightOf(container) + 8;
      for (const node of nodes) {
        if (scrollTopOfNode(container, node) <= threshold) visible = Number(node.dataset.serial);
        else break;
      }
      if (visible !== lastVisibleRef.current) {
        lastVisibleRef.current = visible;
        const parts = monthFromSerial(visible);
        onVisibleMonthChange(parts.year, parts.month);
      }
      const nearStart = visible - currentRange.start <= 2 && currentRange.start > MIN_MONTH_SERIAL;
      const nearEnd = currentRange.end - visible <= 2 && currentRange.end < MAX_MONTH_SERIAL;
      if (nearStart || nearEnd) {
        const node = getMonthNode(visible);
        const nextRange = centeredMonthRange(visible);
        if (node && (nextRange.start !== currentRange.start || nextRange.end !== currentRange.end)) {
          pendingRestoreRef.current = { serial: visible, offset: container.scrollTop - contentTopOf(container, node) };
          setRange(nextRange);
        }
      }
    });
  }

  function handleTouchStart(event: TouchEvent<HTMLDivElement>): void {
    const touch = event.touches[0];
    if (touch) touchStart.current = { x: touch.clientX, y: touch.clientY };
  }

  function handleTouchEnd(event: TouchEvent<HTMLDivElement>): void {
    const start = touchStart.current;
    touchStart.current = null;
    const touch = event.changedTouches[0];
    if (!start || !touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
    stopWheelAnimation();
    onSwipeMonth(dx > 0 ? -1 : 1);
  }

  return (
    <Card className="min-w-0 self-start border border-default-200 shadow-sm">
      <CardBody className="gap-0 p-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 pb-2 pt-3 text-[11px] text-default-500">
          <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-primary" /> 选中 / 备忘</span>
          <span className="inline-flex items-center gap-1"><span className="rounded bg-danger-50 px-1 text-[10px] font-semibold text-danger-600 dark:bg-danger-50/20">休</span> 放假</span>
          <span className="inline-flex items-center gap-1"><span className="rounded bg-warning-100 px-1 text-[10px] font-semibold text-warning-700 dark:bg-warning-50/20">班</span> 调休</span>
          <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-success-500" /> 节气</span>
          <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-primary-400" /> 节日</span>
        </div>

        <div
          ref={containerRef}
          role="region"
          tabIndex={0}
          aria-label="万年历连续月历"
          onScroll={handleScroll}
          onKeyDown={event => {
            stopWheelAnimation();
            onKeyDown(event);
          }}
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
          className="relative mx-2 mb-2 h-[604px] min-h-[420px] max-h-[calc(100vh-180px)] touch-pan-y overflow-y-auto overscroll-contain rounded-large border border-dashed border-default-200 bg-content1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 [scrollbar-width:thin] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-default-300 [&::-webkit-scrollbar-track]:bg-transparent"
        >
          <div
            data-weekday-header
            className="sticky top-0 z-20 grid grid-cols-7 border-b border-dashed border-default-200 bg-content1/95 backdrop-blur-sm"
          >
            {weekOrder.map((week, index) => (
              <div
                key={week}
                className={`py-1.5 text-center text-[11px] font-medium ${index < 6 ? "border-r border-dashed border-default-200" : ""} ${week === 0 || week === 6 ? "text-danger" : "text-default-500"}`}
              >
                周{WEEK_LABELS[week]}
              </div>
            ))}
          </div>

          <div role="grid" aria-label={`${initialYear}年${initialMonth}月连续日历`}>
            {weeks.map((week, rowIndex) => {
              const endedIndex = week.days.findIndex(
                day => isValidDateParts(day) && day.day === daysInMonth(day.year, day.month),
              );
              const endedMonth = endedIndex >= 0 ? week.days[endedIndex].month : undefined;
              return (
              <div
                key={week.key}
                data-serial={week.anchorSerial}
                role="row"
                className="relative grid grid-cols-7"
              >
                {week.days.map((parts, col) => {
                  if (!isValidDateParts(parts)) {
                    return (
                      <span
                        key={`${week.key}-${col}`}
                        aria-hidden="true"
                        className={`min-h-[82px] ${col < 6 ? "border-r border-dashed border-default-200" : ""} ${rowIndex < weeks.length - 1 ? "border-b border-dashed border-default-200" : ""}`}
                      />
                    );
                  }
                  const info = getCalendarDay(parts.year, parts.month, parts.day);
                  const mark = marks[info.key];
                  const hasMark = markHasContent(mark);
                  const noteDot = Boolean(mark?.note?.trim());
                  const tagLabel = mark?.tag?.trim();
                  const tripLabel = mark?.trip?.trim();
                  const markLabel = tripLabel || tagLabel;
                  const isSelected = info.key === selectedKey;
                  const isToday = info.key === todayKey;
                  const isTripPicked = tripSelection.has(info.key);
                  const dashedBorder = `${col < 6 ? "border-r" : ""} ${rowIndex < weeks.length - 1 ? "border-b" : ""} border-dashed border-default-200`;

                  return (
                    <button
                      key={info.key}
                      type="button"
                      role="gridcell"
                      aria-selected={isSelected}
                      aria-label={`${info.year}年${info.month}月${info.day}日 农历${info.lunarMonth}月${info.lunarDay}${info.solarTerm ? ` ${info.solarTerm}` : ""}${info.festivalLabels.length ? ` ${info.festivalLabels.join("、")}` : ""}${hasMark ? " 有标记" : ""}`}
                      onClick={() => {
                        if (tripMode) onToggleTripSelection(info.key);
                        else onSelect({ year: info.year, month: info.month, day: info.day });
                      }}
                      onContextMenu={event => {
                        event.preventDefault();
                        onDateContextMenu(info.key, event);
                      }}
                      onMouseEnter={event => onDateHoverStart(info.key, event)}
                      onMouseMove={onDateHoverMove}
                      onMouseLeave={onDateHoverEnd}
                      className={`relative flex min-h-[82px] min-w-0 flex-col items-center justify-center gap-0.5 px-0.5 py-1.5 text-center transition-colors hover:bg-default-100/70 focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/60 ${dashedBorder} ${
                        isTripPicked ? "bg-primary-100/55 dark:bg-primary-50/15" : monthTintClass(info.month)
                      } ${
                        isTripPicked
                          ? "ring-2 ring-inset ring-primary/60"
                          : isSelected
                            ? "ring-1 ring-inset ring-primary/45"
                            : isToday
                              ? "ring-1 ring-inset ring-primary/25"
                              : ""
                      } ${tripMode ? "cursor-crosshair" : ""}`}
                    >
                      {noteDot && (
                        <span aria-hidden="true" className="absolute left-1.5 top-2 h-1.5 w-1.5 rounded-full bg-primary" />
                      )}
                      {info.holiday && (
                        <span
                          className={`absolute right-1 top-1 rounded px-1 text-[10px] font-semibold leading-4 ${
                            info.holiday.work
                              ? "bg-warning-100 text-warning-700 dark:bg-warning-50/20 dark:text-warning-300"
                              : "bg-danger-50 text-danger-600 dark:bg-danger-50/20 dark:text-danger-400"
                          }`}
                        >
                          {info.holiday.work ? "班" : "休"}
                        </span>
                      )}
                      <span
                        className={`flex h-8 w-8 items-center justify-center rounded-full text-[15px] font-semibold tabular-nums ${
                          isSelected
                            ? "bg-primary text-primary-foreground shadow-sm"
                            : isToday
                              ? "bg-content1 text-primary ring-2 ring-primary/55"
                              : info.isWeekend
                                ? "text-danger"
                                : "text-foreground"
                        }`}
                      >
                        {info.day}
                      </span>
                      <span className={`max-w-full truncate px-0.5 text-[11px] leading-4 ${subToneClass(info.subTone)}`}>
                        {info.subLabel}
                      </span>
                      {markLabel && (
                        <span
                          className={`max-w-full truncate rounded border px-1 text-[9px] font-medium leading-3 ${
                            tripLabel ? tripToneClass(tripLabel) : "border-default-200 bg-default-100 text-default-600"
                          }`}
                        >
                          {tripLabel ? tripLabel : `#${tagLabel}`}
                        </span>
                      )}
                    </button>
                  );
                })}
                {endedMonth !== undefined && (
                  <span
                    aria-hidden="true"
                    style={{ right: `calc(${((6 - endedIndex) / 7) * 100}% + 8px)` }}
                    className={`pointer-events-none absolute bottom-1 z-10 select-none text-[26px] font-bold leading-none tracking-tight sm:text-[32px] ${monthWatermarkClass(endedMonth)}`}
                  >
                    {endedMonth}月
                  </span>
                )}
              </div>
              );
            })}
          </div>
          <div className="h-12" aria-hidden="true" />
        </div>
      </CardBody>
    </Card>
  );
}

function DatePicker({
  value,
  onChange,
  ariaLabel,
  today,
  weekStart,
  fullWidth = false,
}: {
  value: DateParts;
  onChange: (parts: DateParts) => void;
  ariaLabel: string;
  today: DateParts;
  weekStart: WeekStart;
  fullWidth?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(() => ({ year: value.year, month: value.month }));
  const selectedKey = formatDateKey(value.year, value.month, value.day);
  const todayKey = formatDateKey(today.year, today.month, today.day);
  const weekOrder = weekStart === 1 ? [1, 2, 3, 4, 5, 6, 0] : [0, 1, 2, 3, 4, 5, 6];
  const cells = useMemo(() => buildMonthMatrix(view.year, view.month, weekStart), [view.year, view.month, weekStart]);
  const years = useMemo(
    () => Array.from({ length: MAX_YEAR - MIN_YEAR + 1 }, (_, index) => MIN_YEAR + index),
    [],
  );
  const lunar = useMemo(() => getLunarDateParts(value), [value.year, value.month, value.day]);

  useEffect(() => {
    if (open) setView({ year: value.year, month: value.month });
  }, [open, value.year, value.month]);

  function changeViewMonth(delta: number): void {
    const next = addMonths({ year: view.year, month: view.month, day: 1 }, delta);
    setView({ year: next.year, month: next.month });
  }

  function choose(parts: DateParts): void {
    if (!isValidDateParts(parts)) return;
    onChange(parts);
    setOpen(false);
  }

  return (
    <Popover isOpen={open} onOpenChange={setOpen} placement="bottom-start" offset={6}>
      <PopoverTrigger>
        <Button
          size="sm"
          variant="flat"
          aria-label={ariaLabel}
          className={`h-9 justify-between gap-2 bg-default-100 px-2.5 text-sm font-normal ${fullWidth ? "w-full" : ""}`}
          startContent={<CalendarIcon />}
          endContent={<ChevronDownIcon />}
        >
          <span className="truncate tabular-nums">{value.year}年{value.month}月{value.day}日</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[288px] border border-default-200 bg-content1 p-3 shadow-xl">
        <div className="w-full">
          <div className="mb-2 flex items-center justify-between gap-1">
            <button
              type="button"
              aria-label="上个月"
              onClick={() => changeViewMonth(-1)}
              className="flex h-8 w-8 items-center justify-center rounded-medium text-default-500 transition-colors hover:bg-default-100 hover:text-foreground"
            >
              <ChevronIcon direction="left" />
            </button>
            <div className="flex items-center gap-1">
              <select
                aria-label="选择年份"
                value={view.year}
                onChange={event => setView(prev => ({ ...prev, year: Number(event.target.value) }))}
                className="h-8 rounded-medium border border-default-200 bg-default-100 px-1.5 text-xs text-foreground outline-none focus:border-primary"
              >
                {years.map(year => <option key={year} value={year}>{year}年</option>)}
              </select>
              <select
                aria-label="选择月份"
                value={view.month}
                onChange={event => setView(prev => ({ ...prev, month: Number(event.target.value) }))}
                className="h-8 rounded-medium border border-default-200 bg-default-100 px-1.5 text-xs text-foreground outline-none focus:border-primary"
              >
                {Array.from({ length: 12 }, (_, index) => index + 1).map(month => (
                  <option key={month} value={month}>{month}月</option>
                ))}
              </select>
            </div>
            <button
              type="button"
              aria-label="下个月"
              onClick={() => changeViewMonth(1)}
              className="flex h-8 w-8 items-center justify-center rounded-medium text-default-500 transition-colors hover:bg-default-100 hover:text-foreground"
            >
              <ChevronIcon direction="right" />
            </button>
          </div>

          <div className="grid grid-cols-7 text-center text-[11px] text-default-400">
            {weekOrder.map(week => (
              <span key={week} className={week === 0 || week === 6 ? "text-danger/80" : ""}>
                {WEEK_LABELS[week]}
              </span>
            ))}
          </div>
          <div className="mt-1 grid grid-cols-7 gap-0.5">
            {cells.map(parts => {
              const key = formatDateKey(parts.year, parts.month, parts.day);
              const inMonth = parts.year === view.year && parts.month === view.month;
              const isSelected = key === selectedKey;
              const isToday = key === todayKey;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => choose(parts)}
                  className={`flex h-8 items-center justify-center rounded-small text-xs tabular-nums transition-colors ${
                    isSelected
                      ? "bg-primary font-semibold text-primary-foreground"
                      : isToday
                        ? "bg-primary-100 font-semibold text-primary"
                        : "text-foreground hover:bg-default-100"
                  } ${inMonth ? "" : "opacity-40"}`}
                >
                  {parts.day}
                </button>
              );
            })}
          </div>
          <div className="mt-2 flex items-center justify-between gap-2 border-t border-default-200 pt-2 text-[11px] text-default-500">
            <span className="truncate">农历{lunar.monthLabel}{lunar.dayLabel} · {formatDistanceFromToday(value, today)}</span>
            <Button size="sm" variant="light" color="primary" className="h-7 min-w-0 px-2" onPress={() => choose(today)}>
              今天
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function MiniMonth({
  year,
  month,
  selected,
  todayKey,
  weekStart,
  marks,
  onSelectDay,
  onOpenMonth,
}: {
  year: number;
  month: number;
  selected: DateParts;
  todayKey: string;
  weekStart: WeekStart;
  marks: Marks;
  onSelectDay: (parts: DateParts) => void;
  onOpenMonth: (year: number, month: number) => void;
}) {
  const selectedKey = formatDateKey(selected.year, selected.month, selected.day);
  const isTodayMonth = todayKey.slice(0, 7) === `${year}-${String(month).padStart(2, "0")}`;
  const terms = useMemo(() => getMonthSolarTerms(year, month), [year, month]);
  const weekOrder = weekStart === 1 ? [1, 2, 3, 4, 5, 6, 0] : [0, 1, 2, 3, 4, 5, 6];
  const firstWeekday = weekDayOf({ year, month, day: 1 });
  const lead = weekStart === 1 ? (firstWeekday + 6) % 7 : firstWeekday;
  const total = daysInMonth(year, month);
  const cells: Array<CalendarDay | null> = [];
  for (let index = 0; index < lead; index += 1) cells.push(null);
  for (let day = 1; day <= total; day += 1) cells.push(getCalendarDay(year, month, day));
  while (cells.length < 42) cells.push(null);

  return (
    <Card className={`h-full border border-dashed shadow-none ${isTodayMonth ? "border-primary/40 bg-content1/85 ring-1 ring-primary/15" : "border-default-300 bg-content1/75"}`}>
      <CardBody className="gap-2 p-3">
        <button
          type="button"
          onClick={() => onOpenMonth(year, month)}
          className="group flex w-full items-center justify-between gap-2 rounded-small px-1 py-0.5 text-left transition-colors hover:bg-default-100"
        >
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="text-base font-bold group-hover:text-primary">{month}月</span>
            <span className="truncate text-[11px] text-default-500">
              {terms.length ? terms.map(term => term.name).join(" · ") : `${year}年`}
            </span>
          </span>
          <span className="shrink-0 text-[11px] text-default-400 group-hover:text-primary">月历 ›</span>
        </button>
        <div className="grid grid-cols-7 gap-0.5 text-center text-[10px] text-default-400">
          {weekOrder.map(week => (
            <span key={week} className={week === 0 || week === 6 ? "text-danger/80" : ""}>
              {WEEK_LABELS[week]}
            </span>
          ))}
        </div>
        <div className="grid grid-cols-7 grid-rows-6 gap-0.5">
          {cells.map((info, index) => {
            if (!info) return <span key={`empty-${month}-${index}`} className="h-10" />;
            const isSelected = info.key === selectedKey;
            const isToday = info.key === todayKey;
            const mark = marks[info.key];
            const hasMark = markHasContent(mark);
            return (
              <button
                key={info.key}
                type="button"
                onClick={() => onSelectDay({ year: info.year, month: info.month, day: info.day })}
                className={`relative flex h-10 min-w-0 flex-col items-center justify-center gap-0.5 rounded-small px-0.5 transition-colors hover:bg-default-100 ${
                  isSelected ? "ring-1 ring-inset ring-primary/45" : isToday ? "ring-1 ring-inset ring-primary/25" : ""
                }`}
              >
                {hasMark && <span aria-hidden="true" className="absolute left-1 top-1 h-1 w-1 rounded-full bg-primary" />}
                {info.holiday && (
                  <span
                    className={`absolute right-0 top-0 rounded px-0.5 text-[8px] font-semibold leading-3 ${
                      info.holiday.work
                        ? "bg-warning-100 text-warning-700 dark:bg-warning-50/20 dark:text-warning-300"
                        : "bg-danger-50 text-danger-600 dark:bg-danger-50/20 dark:text-danger-400"
                    }`}
                  >
                    {info.holiday.work ? "班" : "休"}
                  </span>
                )}
                <span
                  className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-medium tabular-nums ${
                    isSelected
                      ? "bg-primary text-primary-foreground shadow-sm"
                      : isToday
                        ? "bg-content1 text-primary ring-2 ring-primary/55"
                        : info.isWeekend
                          ? "text-danger"
                          : "text-foreground"
                  }`}
                >
                  {info.day}
                </span>
                <span className={`max-w-full truncate px-0.5 text-[9px] leading-3 ${subToneClass(info.subTone)}`}>
                  {info.subLabel}
                </span>
              </button>
            );
          })}
        </div>
      </CardBody>
    </Card>
  );
}

type YearSectionProps = {
  year: number;
  selected: DateParts;
  todayKey: string;
  weekStart: WeekStart;
  marks: Marks;
  onSelectDay: (parts: DateParts) => void;
  onOpenMonth: (year: number, month: number) => void;
};

function YearSection({
  year,
  selected,
  todayKey,
  weekStart,
  marks,
  onSelectDay,
  onOpenMonth,
}: YearSectionProps) {
  const highlights = useMemo(() => getYearHighlights(year), [year]);
  const sectionTint = year % 2 === 0
    ? "bg-sky-50/40 dark:bg-sky-400/[0.025]"
    : "bg-amber-50/35 dark:bg-amber-400/[0.02]";

  return (
    <section
      data-year={year}
      className={`relative rounded-large border border-default-200/70 p-2 sm:p-3 ${sectionTint}`}
    >
      <div className="sticky top-0 z-20 mb-3 flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-medium border border-default-200/60 bg-content1/85 px-3 py-2 shadow-sm backdrop-blur-md">
        <h2 className="text-lg font-bold tabular-nums">{year}年</h2>
        <Chip size="sm" variant="flat">12 个月</Chip>
        <span className="text-xs text-default-500">农历、节气与重要节日节点</span>
      </div>
      {highlights.length > 0 && (
        <div className="mb-3 flex flex-wrap gap-1.5">
          {highlights.map(item => (
            <button
              key={`${item.key}-${item.label}`}
              type="button"
              onClick={() => {
                const parts = parseDateKey(item.key);
                if (parts) onSelectDay(parts);
              }}
              className="inline-flex items-center gap-1 rounded-full border border-primary/20 bg-content1/70 px-2 py-0.5 text-[11px] text-primary-700 transition-colors hover:border-primary hover:bg-primary-100 dark:border-primary/20 dark:bg-primary/10 dark:text-primary-300"
            >
              <span className="font-semibold">{item.label}</span>
              <span className="tabular-nums opacity-75">{item.month}/{item.day}</span>
              <span className="opacity-60">{item.lunar}</span>
            </button>
          ))}
        </div>
      )}
      <div className="grid gap-2.5 md:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 12 }, (_, index) => index + 1).map(month => (
          <div key={month} data-year-month={`${year}-${month}`}>
            <MiniMonth
              year={year}
              month={month}
              selected={selected}
              todayKey={todayKey}
              weekStart={weekStart}
              marks={marks}
              onSelectDay={onSelectDay}
              onOpenMonth={onOpenMonth}
            />
          </div>
        ))}
      </div>
    </section>
  );
}

function ContinuousYearCalendar({
  initialYear,
  selected,
  todayKey,
  weekStart,
  marks,
  scrollTarget,
  onVisibleYearChange,
  onSelectDay,
  onOpenMonth,
}: {
  initialYear: number;
  selected: DateParts;
  todayKey: string;
  weekStart: WeekStart;
  marks: Marks;
  scrollTarget: YearScrollTarget;
  onVisibleYearChange: (year: number) => void;
  onSelectDay: (parts: DateParts) => void;
  onOpenMonth: (year: number, month: number) => void;
}) {
  const [range, setRange] = useState<YearRange>(() => centeredYearRange(initialYear));
  const rangeRef = useRef(range);
  rangeRef.current = range;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pendingRestoreRef = useRef<{ year: number; offset: number } | null>(null);
  const pendingTargetRef = useRef<{ year: number; month?: number; smooth: boolean } | null>(null);
  const firstTargetRef = useRef(true);
  const rafRef = useRef<number | null>(null);
  const smoothUnlockRef = useRef<number | null>(null);
  const lastVisibleYearRef = useRef<number | null>(null);

  const getYearNode = useCallback((year: number): HTMLElement | null => {
    return containerRef.current?.querySelector<HTMLElement>(`[data-year="${year}"]`) ?? null;
  }, []);

  const getMonthNode = useCallback((year: number, month: number): HTMLElement | null => {
    return containerRef.current?.querySelector<HTMLElement>(`[data-year-month="${year}-${month}"]`) ?? null;
  }, []);

  const contentTopOf = useCallback((container: HTMLDivElement, node: HTMLElement): number => {
    return container.scrollTop + node.getBoundingClientRect().top - container.getBoundingClientRect().top;
  }, []);

  const scrollToTarget = useCallback((target: { year: number; month?: number }, smooth: boolean): void => {
    const container = containerRef.current;
    const yearNode = getYearNode(target.year);
    if (!container || !yearNode) return;
    let top = contentTopOf(container, yearNode);
    if (target.month !== undefined) {
      const monthNode = getMonthNode(target.year, target.month);
      if (monthNode) top = Math.max(top, contentTopOf(container, monthNode) - 52);
    }
    const max = Math.max(0, container.scrollHeight - container.clientHeight);
    const clampedTop = Math.min(max, Math.max(0, top));
    if (smooth) container.scrollTo({ top: clampedTop, behavior: "smooth" });
    else container.scrollTop = clampedTop;
  }, [contentTopOf, getMonthNode, getYearNode]);

  useLayoutEffect(() => {
    if (smoothUnlockRef.current !== null) {
      window.clearTimeout(smoothUnlockRef.current);
      smoothUnlockRef.current = null;
    }
    pendingTargetRef.current = null;
    const targetYear = Math.min(MAX_YEAR, Math.max(MIN_YEAR, Math.trunc(scrollTarget.year)));
    const smooth = firstTargetRef.current ? false : scrollTarget.smooth;
    firstTargetRef.current = false;
    const currentRange = rangeRef.current;
    const nearStart = targetYear - currentRange.start <= 1 && currentRange.start > MIN_YEAR;
    const nearEnd = currentRange.end - targetYear <= 1 && currentRange.end < MAX_YEAR;
    if (targetYear < currentRange.start || targetYear > currentRange.end || nearStart || nearEnd) {
      pendingTargetRef.current = { year: targetYear, month: scrollTarget.month, smooth };
      setRange(centeredYearRange(targetYear));
    } else {
      scrollToTarget({ year: targetYear, month: scrollTarget.month }, smooth);
    }
  }, [scrollTarget, scrollToTarget]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const restore = pendingRestoreRef.current;
    if (restore) {
      pendingRestoreRef.current = null;
      const node = getYearNode(restore.year);
      if (node) container.scrollTop = Math.max(0, contentTopOf(container, node) + restore.offset);
      return;
    }
    const pending = pendingTargetRef.current;
    if (!pending) return;
    if (pending.smooth) {
      scrollToTarget({ year: pending.year, month: pending.month }, true);
      if (smoothUnlockRef.current !== null) window.clearTimeout(smoothUnlockRef.current);
      smoothUnlockRef.current = window.setTimeout(() => {
        smoothUnlockRef.current = null;
        pendingTargetRef.current = null;
        container.dispatchEvent(new Event("scroll"));
      }, 700);
    } else {
      pendingTargetRef.current = null;
      scrollToTarget({ year: pending.year, month: pending.month }, false);
    }
  }, [range.start, range.end, contentTopOf, getYearNode, scrollToTarget]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (smoothUnlockRef.current !== null) window.clearTimeout(smoothUnlockRef.current);
    };
  }, []);

  function handleScroll(): void {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      const container = containerRef.current;
      if (!container || pendingRestoreRef.current || pendingTargetRef.current) return;
      const currentRange = rangeRef.current;
      const nodes = Array.from(container.querySelectorAll<HTMLElement>("[data-year]"));
      if (nodes.length === 0) return;
      const threshold = container.scrollTop + 8;
      let visible = currentRange.start;
      for (const node of nodes) {
        if (contentTopOf(container, node) <= threshold) visible = Number(node.dataset.year);
        else break;
      }
      if (visible !== lastVisibleYearRef.current) {
        lastVisibleYearRef.current = visible;
        onVisibleYearChange(visible);
      }
      const nearStart = visible - currentRange.start <= 1 && currentRange.start > MIN_YEAR;
      const nearEnd = currentRange.end - visible <= 1 && currentRange.end < MAX_YEAR;
      if (nearStart || nearEnd) {
        const node = getYearNode(visible);
        const nextRange = centeredYearRange(visible);
        if (node && (nextRange.start !== currentRange.start || nextRange.end !== currentRange.end)) {
          pendingRestoreRef.current = { year: visible, offset: container.scrollTop - contentTopOf(container, node) };
          setRange(nextRange);
        }
      }
    });
  }

  const years = useMemo(
    () => Array.from({ length: range.end - range.start + 1 }, (_, index) => range.start + index),
    [range.start, range.end],
  );

  return (
    <Card className="min-w-0 border border-default-200 shadow-sm">
      <CardBody className="gap-0 p-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 pb-2 pt-3 text-[11px] text-default-500">
          <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-primary" /> 选中 / 备忘</span>
          <span className="inline-flex items-center gap-1"><span className="rounded bg-danger-50 px-1 text-[10px] font-semibold text-danger-600 dark:bg-danger-50/20">休</span> 放假</span>
          <span className="inline-flex items-center gap-1"><span className="rounded bg-warning-100 px-1 text-[10px] font-semibold text-warning-700 dark:bg-warning-50/20">班</span> 调休</span>
          <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-success-500" /> 节气</span>
          <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-primary-400" /> 节日</span>
        </div>
        <div
          ref={containerRef}
          role="region"
          tabIndex={0}
          aria-label="万年历年历连续滚动"
          onScroll={handleScroll}
          className="relative mx-2 mb-2 h-[min(78vh,820px)] min-h-[520px] touch-pan-y overflow-y-auto overscroll-contain rounded-large border border-dashed border-default-200 bg-content1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 [scrollbar-width:thin] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-default-300 [&::-webkit-scrollbar-track]:bg-transparent"
        >
          <div className="flex flex-col gap-3 p-2 pb-16">
            {years.map(year => (
              <YearSection
                key={year}
                year={year}
                selected={selected}
                todayKey={todayKey}
                weekStart={weekStart}
                marks={marks}
                onSelectDay={onSelectDay}
                onOpenMonth={onOpenMonth}
              />
            ))}
          </div>
        </div>
      </CardBody>
    </Card>
  );
}

function InfoRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 gap-2 text-xs">
      <span className="w-14 shrink-0 text-default-500">{label}</span>
      <span className="min-w-0 text-foreground">{children}</span>
    </div>
  );
}

function PillarCard({ title, value, naYin }: { title: string; value: string; naYin: string }) {
  return (
    <div className="rounded-medium border border-default-200 bg-default-50 px-2 py-2.5 text-center">
      <p className="text-[11px] text-default-500">{title}</p>
      <p className="mt-0.5 text-lg font-bold tracking-wider">{value}</p>
      <p className="mt-0.5 truncate text-[10px] text-default-500" title={naYin}>{naYin}</p>
    </div>
  );
}

type CalcTab = "diff" | "offset" | "lunar";

function DateToolsModal({
  isOpen,
  selected,
  today,
  weekStart,
  onJump,
  onClose,
}: {
  isOpen: boolean;
  selected: DateParts;
  today: DateParts;
  weekStart: WeekStart;
  onJump: (parts: DateParts) => void;
  onClose: () => void;
}) {
  const selectedKey = formatDateKey(selected.year, selected.month, selected.day);
  const todayKey = formatDateKey(today.year, today.month, today.day);
  const [tab, setTab] = useState<CalcTab>("diff");
  const [diffStart, setDiffStart] = useState(selectedKey);
  const [diffEnd, setDiffEnd] = useState(todayKey);
  const [offsetAmount, setOffsetAmount] = useState("30");
  const [offsetDirection, setOffsetDirection] = useState<"after" | "before">("after");
  const initialLunar = useMemo(() => getLunarDateParts(selected), [selected.year, selected.month, selected.day]);
  const [lunarYear, setLunarYear] = useState(initialLunar.year);
  const [lunarMonthValue, setLunarMonthValue] = useState(`${initialLunar.leap ? "L" : ""}${initialLunar.month}`);
  const [lunarDay, setLunarDay] = useState(initialLunar.day);

  useEffect(() => {
    setDiffStart(selectedKey);
  }, [selectedKey]);

  useEffect(() => {
    const lunar = getLunarDateParts(selected);
    setLunarYear(lunar.year);
    setLunarMonthValue(`${lunar.leap ? "L" : ""}${lunar.month}`);
    setLunarDay(lunar.day);
  }, [selected.year, selected.month, selected.day]);

  const diffStartParts = parseDateKey(diffStart);
  const diffEndParts = parseDateKey(diffEnd);
  const diffDays = diffStartParts && diffEndParts ? daysBetween(diffStartParts, diffEndParts) : null;
  const absDiff = diffDays === null ? 0 : Math.abs(diffDays);
  const diffWeeks = Math.floor(absDiff / 7);
  const diffRemainder = absDiff % 7;

  const offsetDays = Math.min(99999, Math.max(0, Math.trunc(Number(offsetAmount) || 0)));
  const offsetResult = useMemo(() => {
    if (!Number.isFinite(offsetDays) || offsetDays < 0) return null;
    const result = addDays(selected, offsetDirection === "after" ? offsetDays : -offsetDays);
    return isValidDateParts(result) ? result : null;
  }, [selected, offsetDays, offsetDirection]);
  const offsetInfo = offsetResult ? getCalendarDay(offsetResult.year, offsetResult.month, offsetResult.day) : null;

  const lunarMonthOptions = useMemo(() => getLunarMonthOptions(lunarYear), [lunarYear]);
  const lunarMonthOption = useMemo(
    () => lunarMonthOptions.find(option => option.value === lunarMonthValue) ?? lunarMonthOptions[0],
    [lunarMonthOptions, lunarMonthValue],
  );
  const lunarDayCount = lunarMonthOption?.dayCount ?? 30;
  const lunarTarget = useMemo(() => {
    const parsed = parseLunarMonthValue(lunarMonthValue);
    if (!parsed) return null;
    return solarFromLunar(lunarYear, parsed.month, parsed.leap, lunarDay);
  }, [lunarYear, lunarMonthValue, lunarDay]);
  const lunarTargetInfo = lunarTarget ? getCalendarDay(lunarTarget.year, lunarTarget.month, lunarTarget.day) : null;

  function changeLunarYear(year: number): void {
    setLunarYear(year);
    const options = getLunarMonthOptions(year);
    if (!options.some(option => option.value === lunarMonthValue)) {
      const parsed = parseLunarMonthValue(lunarMonthValue);
      const fallback =
        (parsed ? options.find(option => !option.leap && option.month === parsed.month) : undefined)
        ?? options.find(option => !option.leap)
        ?? options[0];
      if (fallback) {
        setLunarMonthValue(fallback.value);
        setLunarDay(day => Math.min(day, fallback.dayCount));
      }
    }
  }

  function changeLunarMonth(value: string): void {
    setLunarMonthValue(value);
    const option = lunarMonthOptions.find(item => item.value === value);
    if (option) setLunarDay(day => Math.min(day, option.dayCount));
  }

  const years = useMemo(
    () => Array.from({ length: MAX_YEAR - MIN_YEAR + 1 }, (_, index) => MIN_YEAR + index),
    [],
  );

  return (
    <Modal isOpen={isOpen} onOpenChange={open => { if (!open) onClose(); }} size="3xl" scrollBehavior="inside" placement="center">
      <ModalContent>
        <ModalHeader className="flex flex-col gap-1">
          <span>日期工具</span>
          <span className="text-xs font-normal leading-5 text-default-500">
            日期间隔、N 天后/前与农历公历互跳。计算结果可直接定位到日历中的对应日期。
          </span>
        </ModalHeader>
        <ModalBody className="gap-4 pb-5">
          <div className="flex flex-wrap items-center gap-1 self-start rounded-medium bg-default-100 p-1">
            {([
              { key: "diff", label: "日期间隔" },
              { key: "offset", label: "N 天后/前" },
              { key: "lunar", label: "农历跳转" },
            ] as const).map(item => (
              <button
                key={item.key}
                type="button"
                onClick={() => setTab(item.key)}
                className={`rounded-small px-3 py-1.5 text-xs font-medium transition-colors ${tab === item.key ? "bg-primary text-primary-foreground shadow-sm" : "text-default-500 hover:bg-default-200/60"}`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <p className="text-xs leading-5 text-default-500">
            {tab === "diff"
              ? "选择开始与结束日期，查看相差天数、周数及先后关系。"
              : tab === "offset"
                ? "以当前选中日期为基准，计算 N 天后或 N 天前的公历日期。"
                : "选择农历年月日，自动换算为对应公历日期并定位。"}
          </p>

        {tab === "diff" && (
          <div className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="flex flex-col gap-1 text-[11px] text-default-500">
                <span>开始日期</span>
                <DatePicker
                  value={diffStartParts ?? selected}
                  onChange={parts => setDiffStart(formatDateKey(parts.year, parts.month, parts.day))}
                  ariaLabel="开始日期"
                  today={today}
                  weekStart={weekStart}
                  fullWidth
                />
              </div>
              <div className="flex flex-col gap-1 text-[11px] text-default-500">
                <span>结束日期</span>
                <DatePicker
                  value={diffEndParts ?? today}
                  onChange={parts => setDiffEnd(formatDateKey(parts.year, parts.month, parts.day))}
                  ariaLabel="结束日期"
                  today={today}
                  weekStart={weekStart}
                  fullWidth
                />
              </div>
            </div>
            <div className="rounded-medium border border-dashed border-default-300 bg-default-50 px-3 py-2.5">
              {diffDays === null ? (
                <p className="text-xs text-default-500">请选择两个有效日期</p>
              ) : (
                <>
                  <p className="text-sm font-semibold">
                    相差 {absDiff} 天
                    <span className="ml-2 text-xs font-normal text-default-500">约 {diffWeeks} 周 {diffRemainder} 天</span>
                  </p>
                  <p className="mt-1 text-[11px] text-default-500">
                    {diffDays === 0
                      ? "两个日期为同一天"
                      : diffDays > 0
                        ? `结束日期在开始日期之后 ${diffDays} 天`
                        : `结束日期在开始日期之前 ${Math.abs(diffDays)} 天`}
                  </p>
                </>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                color="primary"
                variant="flat"
                isDisabled={!diffStartParts}
                onPress={() => diffStartParts && onJump(diffStartParts)}
              >
                定位到开始日期
              </Button>
              <Button
                size="sm"
                color="primary"
                variant="flat"
                isDisabled={!diffEndParts}
                onPress={() => diffEndParts && onJump(diffEndParts)}
              >
                定位到结束日期
              </Button>
              <Button
                size="sm"
                variant="light"
                onPress={() => {
                  setDiffStart(diffEnd);
                  setDiffEnd(diffStart);
                }}
              >
                交换日期
              </Button>
            </div>
          </div>
        )}

        {tab === "offset" && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-default-500">从 {formatDateKey(selected.year, selected.month, selected.day)}</span>
              <input
                type="number"
                aria-label="天数"
                min={0}
                max={99999}
                value={offsetAmount}
                onChange={event => setOffsetAmount(event.target.value)}
                className="h-9 w-24 rounded-medium border border-default-200 bg-default-100 px-2.5 text-sm text-foreground outline-none focus:border-primary"
              />
              <div className="inline-flex items-center rounded-medium border border-default-200 p-0.5 text-xs">
                <button
                  type="button"
                  aria-pressed={offsetDirection === "after"}
                  onClick={() => setOffsetDirection("after")}
                  className={`rounded-small px-2 py-1 transition-colors ${offsetDirection === "after" ? "bg-primary text-primary-foreground" : "text-default-500 hover:bg-default-100"}`}
                >
                  天后
                </button>
                <button
                  type="button"
                  aria-pressed={offsetDirection === "before"}
                  onClick={() => setOffsetDirection("before")}
                  className={`rounded-small px-2 py-1 transition-colors ${offsetDirection === "before" ? "bg-primary text-primary-foreground" : "text-default-500 hover:bg-default-100"}`}
                >
                  天前
                </button>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {[
                { amount: 7, direction: "after" as const, label: "7 天后" },
                { amount: 30, direction: "after" as const, label: "30 天后" },
                { amount: 100, direction: "after" as const, label: "100 天后" },
                { amount: 30, direction: "before" as const, label: "30 天前" },
                { amount: 100, direction: "before" as const, label: "100 天前" },
              ].map(preset => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    setOffsetAmount(String(preset.amount));
                    setOffsetDirection(preset.direction);
                  }}
                  className="rounded-full border border-default-200 px-2 py-0.5 text-[11px] text-default-500 transition-colors hover:border-primary hover:text-primary"
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <div className="rounded-medium border border-dashed border-default-300 bg-default-50 px-3 py-2.5">
              {offsetResult && offsetInfo ? (
                <>
                  <p className="text-sm font-semibold">
                    {offsetDays} {offsetDirection === "after" ? "天后" : "天前"}
                    <span className="ml-2 text-xs font-normal text-default-500">
                      {offsetInfo.year}年{offsetInfo.month}月{offsetInfo.day}日 · 周{WEEK_LABELS[offsetInfo.week]}
                    </span>
                  </p>
                  <p className="mt-1 text-[11px] text-default-500">
                    农历{offsetInfo.lunarMonth}月{offsetInfo.lunarDay}
                    {offsetInfo.solarTerm ? ` · 节气 ${offsetInfo.solarTerm}` : ""}
                    {offsetInfo.festivalLabels.length ? ` · ${offsetInfo.festivalLabels.join("、")}` : ""}
                  </p>
                </>
              ) : (
                <p className="text-xs text-default-500">结果超出 1900–2100 年范围</p>
              )}
            </div>
            <Button
              size="sm"
              color="primary"
              variant="flat"
              isDisabled={!offsetResult}
              onPress={() => offsetResult && onJump(offsetResult)}
            >
              跳转到结果日期
            </Button>
          </div>
        )}

        {tab === "lunar" && (
          <div className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-3">
              <label className="flex flex-col gap-1 text-[11px] text-default-500">
                农历年
                <select
                  aria-label="选择农历年"
                  value={lunarYear}
                  onChange={event => changeLunarYear(Number(event.target.value))}
                  className="h-9 rounded-medium border border-default-200 bg-default-100 px-2 text-sm text-foreground outline-none focus:border-primary"
                >
                  {years.map(year => <option key={year} value={year}>{year}年</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-default-500">
                农历月
                <select
                  aria-label="选择农历月"
                  value={lunarMonthOption?.value ?? ""}
                  onChange={event => changeLunarMonth(event.target.value)}
                  className="h-9 rounded-medium border border-default-200 bg-default-100 px-2 text-sm text-foreground outline-none focus:border-primary"
                >
                  {lunarMonthOptions.map(option => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-default-500">
                农历日
                <select
                  aria-label="选择农历日"
                  value={Math.min(lunarDay, lunarDayCount)}
                  onChange={event => setLunarDay(Number(event.target.value))}
                  className="h-9 rounded-medium border border-default-200 bg-default-100 px-2 text-sm text-foreground outline-none focus:border-primary"
                >
                  {Array.from({ length: lunarDayCount }, (_, index) => index + 1).map(day => (
                    <option key={day} value={day}>{lunarDayName(day)}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="rounded-medium border border-dashed border-default-300 bg-default-50 px-3 py-2.5">
              {lunarTarget && lunarTargetInfo ? (
                <>
                  <p className="text-sm font-semibold">
                    农历{lunarYear}年{lunarMonthOption?.label ?? ""}{lunarDayName(lunarDay)}
                    <span className="mx-1.5 text-default-400">→</span>
                    公历 {lunarTarget.year}年{lunarTarget.month}月{lunarTarget.day}日 周{WEEK_LABELS[lunarTargetInfo.week]}
                  </p>
                  <p className="mt-1 text-[11px] text-default-500">
                    距今天 {formatDistanceFromToday(lunarTarget, today)}
                    {lunarTargetInfo.solarTerm ? ` · 节气 ${lunarTargetInfo.solarTerm}` : ""}
                    {lunarTargetInfo.festivalLabels.length ? ` · ${lunarTargetInfo.festivalLabels.join("、")}` : ""}
                  </p>
                </>
              ) : (
                <p className="text-xs text-default-500">当前农历日期超出可转换范围或当月没有该日</p>
              )}
            </div>
            <Button
              size="sm"
              color="primary"
              variant="flat"
              isDisabled={!lunarTarget}
              onPress={() => lunarTarget && onJump(lunarTarget)}
            >
              跳转到该公历日期
            </Button>
          </div>
        )}
        </ModalBody>
      </ModalContent>
    </Modal>
  );
}

function DayDetailCard({
  detail,
  selected,
  today,
  memo,
  tag,
  trip,
  memoError,
  onMemoChange,
  onClearMemo,
  onCopy,
}: {
  detail: DayDetail;
  selected: DateParts;
  today: DateParts;
  memo: string;
  tag?: string;
  trip?: string;
  memoError: string;
  onMemoChange: (value: string) => void;
  onClearMemo: () => void;
  onCopy: () => void;
}) {
  const isToday = formatDateKey(selected.year, selected.month, selected.day) === formatDateKey(today.year, today.month, today.day);
  const distanceDays = daysBetween(today, selected);
  const distance = formatDistanceFromToday(selected, today);
  const chong = detail.chongDesc.startsWith("冲") ? detail.chongDesc : `冲${detail.chongDesc}`;

  return (
    <Card className="min-w-0 border border-default-200 shadow-sm">
      <CardBody className="gap-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-bold sm:text-2xl">{detail.dateText}</h2>
              <Chip size="sm" variant="flat" color={isToday ? "primary" : "default"}>
                {isToday ? `今天 · ${detail.weekdayText}` : detail.weekdayText}
              </Chip>
              <Chip size="sm" variant="flat" color={isToday ? "success" : distanceDays > 0 ? "primary" : "warning"}>
                {distance}
              </Chip>
            </div>
            <p className="mt-1 text-sm font-medium text-foreground">{detail.lunarText}</p>
            <p className="mt-1 text-xs text-default-500">
              {detail.lunarYearGanZhi}{detail.zodiac}年 · {detail.constellation}
            </p>
          </div>
          <Tooltip content="复制日期、农历、干支与宜忌摘要">
            <Button size="sm" variant="flat" color="primary" onPress={onCopy}>复制摘要</Button>
          </Tooltip>
        </div>

        {(detail.solarTerm || detail.festivalLabels.length > 0 || detail.holiday || tag || trip) && (
          <div className="flex flex-wrap gap-1.5">
            {detail.solarTerm && <Chip size="sm" variant="flat" color="success">节气 · {detail.solarTerm}</Chip>}
            {detail.festivalLabels.map(label => (
              <Chip key={label} size="sm" variant="flat" color="primary">{label}</Chip>
            ))}
            {detail.holiday && (
              <Chip size="sm" variant="flat" color={detail.holiday.work ? "warning" : "danger"}>
                {detail.holiday.name} · {detail.holiday.work ? "调休上班" : "放假"}
              </Chip>
            )}
            {tag && <Chip size="sm" variant="bordered">标签 · {tag}</Chip>}
            {trip && <Chip size="sm" variant="flat" color="warning">行程 · {trip}</Chip>}
          </div>
        )}
        {detail.otherFestivals.length > 0 && (
          <p className="text-[11px] text-default-400">其他纪念日：{detail.otherFestivals.join("、")}</p>
        )}

        <div className="grid grid-cols-3 gap-2">
          <PillarCard title="年柱" value={detail.ganZhi.year} naYin={detail.naYin.year} />
          <PillarCard title="月柱" value={detail.ganZhi.month} naYin={detail.naYin.month} />
          <PillarCard title="日柱" value={detail.ganZhi.day} naYin={detail.naYin.day} />
        </div>

        <Divider />

        <section>
          <h3 className="mb-2 text-sm font-semibold">今日宜忌</h3>
          <div className="space-y-2.5">
            <div className="flex items-start gap-2">
              <Chip size="sm" variant="flat" color="success" className="mt-0.5 shrink-0">宜</Chip>
              <div className="flex min-w-0 flex-wrap gap-1.5">
                {detail.yi.length > 0 ? detail.yi.map(item => (
                  <Chip key={item} size="sm" variant="flat" color="success">{item}</Chip>
                )) : <span className="text-xs text-default-400">无</span>}
              </div>
            </div>
            <div className="flex items-start gap-2">
              <Chip size="sm" variant="flat" color="danger" className="mt-0.5 shrink-0">忌</Chip>
              <div className="flex min-w-0 flex-wrap gap-1.5">
                {detail.ji.length > 0 ? detail.ji.map(item => (
                  <Chip key={item} size="sm" variant="flat" color="danger">{item}</Chip>
                )) : <span className="text-xs text-default-400">无</span>}
              </div>
            </div>
          </div>
        </section>

        <section className="rounded-medium border border-default-200 bg-default-50 p-3">
          <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
            <InfoRow label="值神">{detail.tianShen}（{detail.tianShenType} · {detail.tianShenLuck}）</InfoRow>
            <InfoRow label="建除">{detail.zhiXing}日</InfoRow>
            <InfoRow label="星宿">{detail.xiu}宿（{detail.xiuLuck}）</InfoRow>
            <InfoRow label="冲煞">{chong} · 煞{detail.sha}</InfoRow>
            <InfoRow label="胎神">{detail.tai}</InfoRow>
            <InfoRow label="旬空">{detail.xunKong}</InfoRow>
            <InfoRow label="月相">{detail.yueXiang}</InfoRow>
            <InfoRow label="年日">第 {detail.dayOfYear} 天 / 共 {detail.daysInYear} 天</InfoRow>
            <InfoRow label="下一节气">
              {detail.nextTerm ? `${detail.nextTerm.name} · ${detail.nextTerm.dateText}（${detail.nextTerm.daysAfter} 天后）` : "—"}
            </InfoRow>
            <InfoRow label="纳音">年 {detail.naYin.year} · 日 {detail.naYin.day}</InfoRow>
          </div>
          <p className="mt-2 border-t border-default-200 pt-2 text-[11px] leading-5 text-default-500">
            星宿歌诀：{detail.xiuSong}
          </p>
        </section>

        <section className="grid gap-3 sm:grid-cols-2">
          <div>
            <h3 className="mb-1.5 text-xs font-semibold text-success-700 dark:text-success-300">吉神宜趋</h3>
            <p className="text-xs leading-5 text-default-600">{detail.jiShen.join("、") || "—"}</p>
          </div>
          <div>
            <h3 className="mb-1.5 text-xs font-semibold text-danger">凶煞宜忌</h3>
            <p className="text-xs leading-5 text-default-600">{detail.xiongSha.join("、") || "—"}</p>
          </div>
        </section>

        <section className="rounded-medium bg-default-100 px-3 py-2">
          <h3 className="mb-1 text-xs font-semibold text-default-600">彭祖百忌</h3>
          <p className="text-xs leading-5 text-default-600">{detail.pengZuGan}</p>
          <p className="text-xs leading-5 text-default-600">{detail.pengZuZhi}</p>
        </section>

        <Divider />

        <section>
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">本日备忘</h3>
            <span className="text-[11px] text-default-400">{memo.length}/{MEMO_LIMIT}</span>
          </div>
          <Textarea
            id="day-memo-input"
            aria-label="本日备忘"
            placeholder="记录会议、生日、纪念日或待办事项…"
            value={memo}
            maxLength={MEMO_LIMIT}
            minRows={2}
            maxRows={6}
            onValueChange={onMemoChange}
            description="自动保存在本机浏览器，不会上传服务器。"
            classNames={{ inputWrapper: "bg-default-100" }}
          />
          <div className="mt-2 flex min-h-6 items-center justify-between gap-2">
            <span role={memoError ? "alert" : "status"} className={`text-[11px] ${memoError ? "text-danger" : "text-default-400"}`}>
              {memoError || (memo ? "已自动保存到本机" : "选择日期后可直接输入备忘")}
            </span>
            {memo && (
              <Button size="sm" variant="light" color="danger" onPress={onClearMemo}>清空备忘</Button>
            )}
          </div>
        </section>
      </CardBody>
    </Card>
  );
}

export default function PerpetualCalendar() {
  const [today, setToday] = useState<DateParts>(() => todayParts());
  const [selected, setSelected] = useState<DateParts>(() => todayParts());
  const [viewYear, setViewYear] = useState(() => todayParts().year);
  const [viewMonth, setViewMonth] = useState(() => todayParts().month);
  const [viewMode, setViewMode] = useState<ViewMode>("month");
  const [weekStart, setWeekStart] = useState<WeekStart>(loadWeekStart);
  const [marks, setMarks] = useState<Marks>(loadMarks);
  const [memoError, setMemoError] = useState("");
  const [toolsOpen, setToolsOpen] = useState(false);
  const [tripMode, setTripMode] = useState(false);
  const [tripSelection, setTripSelection] = useState<Set<string>>(() => new Set());
  const [tripLabel, setTripLabel] = useState("");
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [tagDraft, setTagDraft] = useState("");
  const [hoverPreview, setHoverPreview] = useState<HoverPreview | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const hoverPointerRef = useRef<{ x: number; y: number } | null>(null);
  const hoverPosRef = useRef({ x: 0, y: 0 });
  const hoverTooltipRef = useRef<HTMLDivElement | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const [scrollTarget, setScrollTarget] = useState<ScrollTarget>(() => {
    const now = todayParts();
    return { year: now.year, month: now.month, nonce: 0, smooth: false };
  });
  const [yearScrollTarget, setYearScrollTarget] = useState<YearScrollTarget>(() => {
    const now = todayParts();
    return { year: now.year, month: now.month, nonce: 0, smooth: false };
  });

  const todayKey = formatDateKey(today.year, today.month, today.day);
  const selectedKey = formatDateKey(selected.year, selected.month, selected.day);
  const detail = useMemo(
    () => getDayDetail(selected.year, selected.month, selected.day),
    [selected.year, selected.month, selected.day],
  );
  const selectedMark = marks[selectedKey];
  const memo = selectedMark?.note ?? "";
  const selectedTag = selectedMark?.tag?.trim() || undefined;
  const selectedTrip = selectedMark?.trip?.trim() || undefined;

  useEffect(() => {
    const timer = window.setInterval(() => setToday(todayParts()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(WEEK_START_KEY, String(weekStart));
    } catch {
      // localStorage 不可用时仍保持当前会话设置。
    }
  }, [weekStart]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const clearHover = (): void => {
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = null;
      }
      hoverPointerRef.current = null;
      setHoverPreview(null);
    };
    window.addEventListener("scroll", clearHover, true);
    window.addEventListener("resize", clearHover);
    return () => {
      window.removeEventListener("scroll", clearHover, true);
      window.removeEventListener("resize", clearHover);
    };
  }, []);

  useEffect(() => {
    if (!contextMenu) return;
    const handlePointerDown = (event: PointerEvent): void => {
      if (contextMenuRef.current?.contains(event.target as Node)) return;
      setContextMenu(null);
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setContextMenu(null);
    };
    const close = (): void => setContextMenu(null);
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [contextMenu]);

  function commitMarks(next: Marks): void {
    setMarks(next);
    try {
      localStorage.setItem(MARKS_KEY, JSON.stringify(next));
      setMemoError("");
    } catch {
      setMemoError("本机存储不可用，备忘可能无法保留。");
    }
  }

  function setMarkField(key: string, field: keyof DayMark, value: string): void {
    const next = { ...marks };
    const current: DayMark = { ...(next[key] ?? {}) };
    if (field === "note") {
      if (value.trim()) current.note = value;
      else delete current.note;
    } else if (value.trim()) {
      current[field] = value.trim().slice(0, field === "tag" ? TAG_LIMIT : TRIP_LIMIT);
    } else {
      delete current[field];
    }
    if (Object.keys(current).length > 0) next[key] = current;
    else delete next[key];
    commitMarks(next);
  }

  function updateMemo(value: string): void {
    setMarkField(selectedKey, "note", value);
  }

  function clearMemo(): void {
    if (!memo) return;
    setMarkField(selectedKey, "note", "");
    addToast({ title: "已清空本日备忘", color: "success" });
  }

  function scrollToMonth(year: number, month: number, smooth: boolean): void {
    const target = clampDate({ year, month, day: 1 });
    setViewYear(target.year);
    setViewMonth(target.month);
    setScrollTarget(prev => ({ year: target.year, month: target.month, nonce: prev.nonce + 1, smooth }));
  }

  function selectDate(parts: DateParts, options: { scroll?: boolean; smooth?: boolean } = {}): void {
    const next = clampDate(parts);
    setSelected(next);
    if (viewMode === "year") {
      setViewYear(next.year);
      setViewMonth(next.month);
      return;
    }
    if (options.scroll === false) return;
    const nextSerial = monthSerial(next.year, next.month);
    const currentSerial = monthSerial(viewYear, viewMonth);
    if (nextSerial !== currentSerial) {
      scrollToMonth(next.year, next.month, options.smooth ?? true);
    }
  }

  function jumpToDate(parts: DateParts): void {
    const next = clampDate(parts);
    setSelected(next);
    setViewYear(next.year);
    setViewMonth(next.month);
    setViewMode("month");
    setScrollTarget(prev => ({ year: next.year, month: next.month, nonce: prev.nonce + 1, smooth: true }));
  }

  function jumpToMonth(year: number, month: number): void {
    const next = clampDate({ year, month, day: selected.day });
    setSelected(next);
    setViewYear(next.year);
    setViewMonth(next.month);
    setViewMode("month");
    setScrollTarget(prev => ({ year: next.year, month: next.month, nonce: prev.nonce + 1, smooth: false, offsetRows: 1 }));
  }

  function navigateMonth(delta: number): void {
    const target = addMonths({ year: viewYear, month: viewMonth, day: 1 }, delta);
    if (target.year < MIN_YEAR || target.year > MAX_YEAR) return;
    scrollToMonth(target.year, target.month, true);
  }

  function navigateYear(delta: number): void {
    const year = viewYear + delta;
    if (year < MIN_YEAR || year > MAX_YEAR) return;
    if (viewMode === "year") {
      setViewYear(year);
      setYearScrollTarget(prev => ({ year, nonce: prev.nonce + 1, smooth: true }));
      return;
    }
    scrollToMonth(year, viewMonth, true);
  }

  function switchViewMode(mode: ViewMode): void {
    setViewMode(mode);
    if (mode === "month") {
      setScrollTarget(prev => ({ year: viewYear, month: viewMonth, nonce: prev.nonce + 1, smooth: false }));
      return;
    }
    const now = todayParts();
    setViewYear(now.year);
    setViewMonth(now.month);
    setYearScrollTarget(prev => ({ year: now.year, month: now.month, nonce: prev.nonce + 1, smooth: false }));
  }

  function goToday(): void {
    const now = todayParts();
    setToday(now);
    setSelected(now);
    setViewYear(now.year);
    setViewMonth(now.month);
    if (viewMode === "year") {
      setYearScrollTarget(prev => ({ year: now.year, month: now.month, nonce: prev.nonce + 1, smooth: true }));
    } else {
      setScrollTarget(prev => ({ year: now.year, month: now.month, nonce: prev.nonce + 1, smooth: true }));
    }
  }

  function handleVisibleMonthChange(year: number, month: number): void {
    setViewYear(year);
    setViewMonth(month);
  }

  function handleVisibleYearChange(year: number): void {
    setViewYear(year);
  }

  function changeWeekStart(value: WeekStart): void {
    setWeekStart(value);
    if (viewMode === "month") {
      setScrollTarget(prev => ({ year: viewYear, month: viewMonth, nonce: prev.nonce + 1, smooth: false }));
    }
  }

  function handleGridKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    let target: DateParts | null = null;
    if (event.key === "ArrowLeft") target = addDays(selected, -1);
    else if (event.key === "ArrowRight") target = addDays(selected, 1);
    else if (event.key === "ArrowUp") target = addDays(selected, -7);
    else if (event.key === "ArrowDown") target = addDays(selected, 7);
    else if (event.key === "PageUp") target = addMonths(selected, -1);
    else if (event.key === "PageDown") target = addMonths(selected, 1);
    else if (event.key === "Home") target = todayParts();
    if (!target || !isDateInRange(target)) return;
    event.preventDefault();
    selectDate(target);
  }

  async function handleCopySummary(): Promise<void> {
    const noteLines: string[] = [];
    if (selectedTag) noteLines.push(`标签：${selectedTag}`);
    if (selectedTrip) noteLines.push(`行程：${selectedTrip}`);
    const summary = buildSummary(detail, selected, today, memo);
    const ok = await copyText(noteLines.length > 0 ? `${summary}\n${noteLines.join("\n")}` : summary);
    addToast({
      title: ok ? "已复制日期摘要" : "复制失败，请手动选择内容",
      color: ok ? "success" : "danger",
    });
  }

  function clearHoverTimer(): void {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  }

  function hoverPosition(clientX: number, clientY: number): { x: number; y: number } {
    const width = 248;
    const estimatedHeight = 180;
    const gap = 12;
    let left = clientX + gap;
    if (left + width > window.innerWidth - 8) left = clientX - width - gap;
    left = Math.min(Math.max(8, left), Math.max(8, window.innerWidth - width - 8));
    let top = clientY + gap;
    if (top + estimatedHeight > window.innerHeight - 8) top = clientY - estimatedHeight - gap;
    top = Math.min(Math.max(8, top), Math.max(8, window.innerHeight - estimatedHeight - 8));
    return { x: left, y: top };
  }

  function handleDateHoverStart(key: string, event: ReactMouseEvent<HTMLButtonElement>): void {
    clearHoverTimer();
    const pointer = { x: event.clientX, y: event.clientY };
    hoverPointerRef.current = pointer;
    if (!markHasContent(marks[key])) return;
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      const current = hoverPointerRef.current ?? pointer;
      const position = hoverPosition(current.x, current.y);
      hoverPosRef.current = position;
      setHoverPreview({ key, x: position.x, y: position.y });
    }, 1500);
  }

  function handleDateHoverMove(event: ReactMouseEvent<HTMLButtonElement>): void {
    const pointer = { x: event.clientX, y: event.clientY };
    hoverPointerRef.current = pointer;
    const tooltip = hoverTooltipRef.current;
    if (!tooltip) return;
    const position = hoverPosition(pointer.x, pointer.y);
    hoverPosRef.current = position;
    tooltip.style.left = `${position.x}px`;
    tooltip.style.top = `${position.y}px`;
  }

  function handleDateHoverEnd(): void {
    clearHoverTimer();
    hoverPointerRef.current = null;
    setHoverPreview(null);
  }

  function toggleTripDate(key: string): void {
    setTripSelection(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleTripMode(): void {
    const next = !tripMode;
    setTripMode(next);
    if (!next) setTripSelection(new Set());
    setContextMenu(null);
  }

  function applyTripMark(): void {
    const label = tripLabel.trim().slice(0, TRIP_LIMIT);
    if (!label || tripSelection.size === 0) return;
    const next = { ...marks };
    for (const key of tripSelection) {
      const current: DayMark = { ...(next[key] ?? {}) };
      current.trip = label;
      next[key] = current;
    }
    const count = tripSelection.size;
    commitMarks(next);
    setTripSelection(new Set());
    setTripLabel("");
    addToast({ title: `已为 ${count} 天标记「${label}」`, color: "success" });
  }

  function clearTripMarks(): void {
    const next: Marks = {};
    let changed = false;
    for (const [key, mark] of Object.entries(marks)) {
      if (!mark.trip) {
        next[key] = mark;
        continue;
      }
      changed = true;
      const copy: DayMark = { ...mark };
      delete copy.trip;
      if (Object.keys(copy).length > 0) next[key] = copy;
    }
    if (!changed) return;
    commitMarks(next);
    setTripSelection(new Set());
    addToast({ title: "已清除全部临时标记", color: "success" });
  }

  function handleDateContextMenu(dateKey: string, event: ReactMouseEvent<HTMLButtonElement>): void {
    if (tripMode) {
      toggleTripDate(dateKey);
      return;
    }
    const parts = parseDateKey(dateKey);
    if (parts) selectDate(parts, { scroll: false });
    setTagDraft(marks[dateKey]?.tag ?? "");
    const menuWidth = 244;
    const menuHeight = 190;
    const x = Math.min(Math.max(8, event.clientX), Math.max(8, window.innerWidth - menuWidth - 8));
    const y = Math.min(Math.max(8, event.clientY), Math.max(8, window.innerHeight - menuHeight - 8));
    setContextMenu({ key: dateKey, x, y });
  }

  function saveContextTag(): void {
    if (!contextMenu) return;
    setMarkField(contextMenu.key, "tag", tagDraft);
    setContextMenu(null);
  }

  function clearContextMark(): void {
    if (!contextMenu) return;
    const next = { ...marks };
    delete next[contextMenu.key];
    commitMarks(next);
    setContextMenu(null);
    addToast({ title: "已清除本日标记", color: "success" });
  }

  function editContextNote(): void {
    if (!contextMenu) return;
    const parts = parseDateKey(contextMenu.key);
    const switchToMonth = viewMode === "year" && parts !== null;
    setContextMenu(null);
    if (switchToMonth && parts) {
      setSelected(parts);
      setViewYear(parts.year);
      setViewMonth(parts.month);
      setViewMode("month");
      setScrollTarget(prev => ({ year: parts.year, month: parts.month, nonce: prev.nonce + 1, smooth: false }));
    }
    window.setTimeout(() => {
      const input = document.getElementById("day-memo-input") as HTMLTextAreaElement | null;
      if (!input) return;
      input.focus();
      if (window.innerWidth < 1280) input.scrollIntoView({ block: "center", behavior: "smooth" });
    }, switchToMonth ? 120 : 30);
  }

  const contextParts = contextMenu ? parseDateKey(contextMenu.key) : null;
  const contextInfo = contextParts ? getCalendarDay(contextParts.year, contextParts.month, contextParts.day) : null;
  const hoverMark = hoverPreview ? marks[hoverPreview.key] : undefined;

  return (
    <div className="mx-auto flex w-full min-w-0 max-w-[1180px] flex-col gap-3">
      <Card className="border border-default-200 shadow-sm">
        <CardBody className="gap-2.5 p-3 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1">
                {viewMode === "month" ? (
                  <>
                    <Tooltip content="上一年">
                      <Button isIconOnly size="sm" variant="flat" aria-label="上一年" onPress={() => navigateYear(-1)}>
                        <ChevronIcon direction="left" double />
                      </Button>
                    </Tooltip>
                    <Tooltip content="上个月">
                      <Button isIconOnly size="sm" variant="flat" aria-label="上个月" onPress={() => navigateMonth(-1)}>
                        <ChevronIcon direction="left" />
                      </Button>
                    </Tooltip>
                  </>
                ) : (
                  <Tooltip content="上一年">
                    <Button isIconOnly size="sm" variant="flat" aria-label="上一年" onPress={() => navigateYear(-1)}>
                      <ChevronIcon direction="left" />
                    </Button>
                  </Tooltip>
                )}
              </div>
              <h2 className="min-w-[6.5rem] text-center text-lg font-bold tabular-nums sm:min-w-[8rem] sm:text-xl">
                {viewMode === "month" ? `${viewYear}年${viewMonth}月` : `${viewYear}年`}
              </h2>
              <div className="flex items-center gap-1">
                {viewMode === "month" ? (
                  <>
                    <Tooltip content="下个月">
                      <Button isIconOnly size="sm" variant="flat" aria-label="下个月" onPress={() => navigateMonth(1)}>
                        <ChevronIcon direction="right" />
                      </Button>
                    </Tooltip>
                    <Tooltip content="下一年">
                      <Button isIconOnly size="sm" variant="flat" aria-label="下一年" onPress={() => navigateYear(1)}>
                        <ChevronIcon direction="right" double />
                      </Button>
                    </Tooltip>
                  </>
                ) : (
                  <Tooltip content="下一年">
                    <Button isIconOnly size="sm" variant="flat" aria-label="下一年" onPress={() => navigateYear(1)}>
                      <ChevronIcon direction="right" />
                    </Button>
                  </Tooltip>
                )}
              </div>
            </div>

            <div className="inline-flex items-center rounded-medium bg-default-100 p-0.5" role="group" aria-label="切换月历或年历视图">
              <button
                type="button"
                aria-pressed={viewMode === "month"}
                onClick={() => switchViewMode("month")}
                className={`inline-flex h-8 min-w-[68px] items-center justify-center gap-1.5 rounded-small px-3 text-xs font-medium transition-colors ${
                  viewMode === "month"
                    ? "bg-content1 text-foreground"
                    : "text-default-500 hover:text-foreground"
                }`}
              >
                <CalendarIcon />
                月历
              </button>
              <button
                type="button"
                aria-pressed={viewMode === "year"}
                onClick={() => switchViewMode("year")}
                className={`inline-flex h-8 min-w-[68px] items-center justify-center gap-1.5 rounded-small px-3 text-xs font-medium transition-colors ${
                  viewMode === "year"
                    ? "bg-content1 text-foreground"
                    : "text-default-500 hover:text-foreground"
                }`}
              >
                <YearViewIcon />
                年历
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <DatePicker
              value={selected}
              onChange={jumpToDate}
              ariaLabel="跳转到指定日期"
              today={today}
              weekStart={weekStart}
            />
            <Button
              size="sm"
              variant={toolsOpen ? "solid" : "flat"}
              color={toolsOpen ? "primary" : "default"}
              className="h-9"
              aria-haspopup="dialog"
              startContent={<CalculatorIcon />}
              endContent={<span className={`transition-transform ${toolsOpen ? "rotate-180" : ""}`}><ChevronDownIcon /></span>}
              onPress={() => setToolsOpen(open => !open)}
            >
              日期工具
            </Button>
            <Tooltip content="临时标注模式：多选日期并标记行程或地点">
              <Button
                size="sm"
                variant={tripMode ? "solid" : "flat"}
                color={tripMode ? "warning" : "default"}
                className="h-9"
                aria-label="临时标注模式"
                aria-pressed={tripMode}
                startContent={<MapPinIcon />}
                onPress={toggleTripMode}
              >
                临时标注
              </Button>
            </Tooltip>
            <div className="inline-flex items-center rounded-medium border border-default-200 p-0.5 text-xs">
              <button
                type="button"
                aria-pressed={weekStart === 0}
                onClick={() => changeWeekStart(0)}
                className={`rounded-small px-2 py-1 transition-colors ${weekStart === 0 ? "bg-primary text-primary-foreground" : "text-default-500 hover:bg-default-100"}`}
              >
                周日开头
              </button>
              <button
                type="button"
                aria-pressed={weekStart === 1}
                onClick={() => changeWeekStart(1)}
                className={`rounded-small px-2 py-1 transition-colors ${weekStart === 1 ? "bg-primary text-primary-foreground" : "text-default-500 hover:bg-default-100"}`}
              >
                周一开头
              </button>
            </div>
          </div>

          {tripMode && (
            <div className="flex flex-wrap items-center gap-2 rounded-medium border border-warning-200 bg-warning-50/60 px-2.5 py-2 text-xs dark:border-warning-400/25 dark:bg-warning-400/10">
              <span className="inline-flex items-center gap-1 font-medium text-warning-700 dark:text-warning-300">
                <MapPinIcon />
                临时标注
              </span>
              <span className="text-default-500">点击或右键选择日期 · 已选 {tripSelection.size} 天</span>
              <div className="ml-auto flex flex-wrap items-center gap-1.5">
                <input
                  aria-label="行程地点或事项"
                  value={tripLabel}
                  maxLength={TRIP_LIMIT}
                  placeholder="地点 / 事项，如：京都"
                  onChange={event => setTripLabel(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      applyTripMark();
                    }
                  }}
                  className="h-8 w-44 rounded-medium border border-default-200 bg-content1 px-2 text-xs text-foreground outline-none focus:border-primary"
                />
                <Button
                  size="sm"
                  color="warning"
                  variant="flat"
                  isDisabled={tripSelection.size === 0 || !tripLabel.trim()}
                  onPress={applyTripMark}
                >
                  标记{tripSelection.size > 0 ? ` ${tripSelection.size} 天` : ""}
                </Button>
                <Button size="sm" variant="light" onPress={clearTripMarks}>清除临时标记</Button>
                <Button size="sm" variant="light" onPress={toggleTripMode}>退出</Button>
              </div>
            </div>
          )}
        </CardBody>
      </Card>

      <DateToolsModal
        isOpen={toolsOpen}
        selected={selected}
        today={today}
        weekStart={weekStart}
        onJump={parts => {
          jumpToDate(parts);
          setToolsOpen(false);
        }}
        onClose={() => setToolsOpen(false)}
      />

      {viewMode === "month" ? (
        <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(360px,0.82fr)]">
          <div className="relative min-w-0">
            <ContinuousCalendar
              initialYear={viewYear}
              initialMonth={viewMonth}
              selectedKey={selectedKey}
              todayKey={todayKey}
              weekStart={weekStart}
              marks={marks}
              tripMode={tripMode}
              tripSelection={tripSelection}
              scrollTarget={scrollTarget}
              onSelect={selectDate}
              onToggleTripSelection={toggleTripDate}
              onVisibleMonthChange={handleVisibleMonthChange}
              onSwipeMonth={navigateMonth}
              onKeyDown={handleGridKeyDown}
              onDateContextMenu={handleDateContextMenu}
              onDateHoverStart={handleDateHoverStart}
              onDateHoverMove={handleDateHoverMove}
              onDateHoverEnd={handleDateHoverEnd}
            />
            <Button
              size="sm"
              color="primary"
              radius="full"
              aria-label="回到今日"
              className="absolute bottom-4 right-4 z-30 h-10 gap-1.5 px-4 shadow-lg"
              startContent={<TodayIcon />}
              onPress={goToday}
            >
              今日
            </Button>
          </div>
          <div className="flex min-w-0 flex-col gap-4">
            <DayDetailCard
              detail={detail}
              selected={selected}
              today={today}
              memo={memo}
              tag={selectedTag}
              trip={selectedTrip}
              memoError={memoError}
              onMemoChange={updateMemo}
              onClearMemo={clearMemo}
              onCopy={() => void handleCopySummary()}
            />
          </div>
        </div>
      ) : (
        <div className="relative min-w-0">
          <ContinuousYearCalendar
            initialYear={viewYear}
            selected={selected}
            todayKey={todayKey}
            weekStart={weekStart}
            marks={marks}
            scrollTarget={yearScrollTarget}
            onVisibleYearChange={handleVisibleYearChange}
            onSelectDay={selectDate}
            onOpenMonth={jumpToMonth}
          />
          <Button
            size="sm"
            color="primary"
            radius="full"
            aria-label="回到今日"
            className="absolute bottom-4 right-4 z-30 h-10 gap-1.5 px-4 shadow-lg"
            startContent={<TodayIcon />}
            onPress={goToday}
          >
            今日
          </Button>
        </div>
      )}

      <Accordion variant="bordered">
        <AccordionItem
          key="guide"
          aria-label="使用说明"
          title="使用说明"
          subtitle="连续月历、日期工具、本地标记与快捷操作"
        >
          <div className="flex flex-col gap-3 pb-2 text-sm leading-6 text-default-600">
            <div className="grid gap-2 sm:grid-cols-2">
              <p><strong className="font-medium text-foreground">连续月历：</strong>在月历中滚动鼠标滚轮或滑动触摸板，可跨月份连续浏览；不同月份用浅色底纹与月底水印区分，顶部年月会随滚动自动联动。</p>
              <p><strong className="font-medium text-foreground">日期工具：</strong>点击顶部“日期工具”打开弹窗，可计算日期间隔、N 天后/前，或按农历日期跳转到公历。</p>
              <p><strong className="font-medium text-foreground">本地标记：</strong>右键某一天可编辑备忘、添加标签或清除标记；在临时标注模式下可多选日期批量标注行程地点。</p>
              <p><strong className="font-medium text-foreground">悬浮预览：</strong>鼠标在有备忘、标签或行程的日期上停留 1.5 秒，预览会跟随鼠标显示；移出日期即隐藏。</p>
              <p><strong className="font-medium text-foreground">年视图：</strong>切换“年历”后会聚焦今天所在月份，可像月历一样连续滚动浏览年份；不同年份使用浅色底纹区分。</p>
              <p><strong className="font-medium text-foreground">本地保存：</strong>备忘、标签和行程只保存在当前浏览器，不会上传服务器；清除浏览器数据后不会恢复。</p>
            </div>
            <p>键盘可用方向键切换日期，<code>PageUp</code> / <code>PageDown</code> 切换月份，<code>Home</code> 回到今日。日历范围为 1900–2100 年。</p>
          </div>
        </AccordionItem>
      </Accordion>

      {contextMenu && contextInfo && (
        <div
          ref={contextMenuRef}
          role="menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          className="fixed z-50 w-[244px] rounded-large border border-default-200 bg-content1 p-2 shadow-xl"
        >
          <div className="px-2 pb-1.5 pt-1">
            <p className="text-xs font-semibold">
              {contextInfo.month}月{contextInfo.day}日 · 周{WEEK_LABELS[contextInfo.week]}
            </p>
            <p className="mt-0.5 text-[11px] text-default-500">
              农历{contextInfo.lunarMonth}月{contextInfo.lunarDay}
              {contextInfo.solarTerm ? ` · ${contextInfo.solarTerm}` : ""}
            </p>
          </div>
          <div className="px-1.5 pb-1">
            <label htmlFor="calendar-tag-input" className="text-[11px] text-default-500">标签</label>
            <div className="mt-1 flex gap-1">
              <input
                id="calendar-tag-input"
                autoFocus
                value={tagDraft}
                maxLength={TAG_LIMIT}
                placeholder="如：生日、旅行"
                onChange={event => setTagDraft(event.target.value)}
                onKeyDown={event => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    saveContextTag();
                  }
                }}
                className="h-8 min-w-0 flex-1 rounded-medium border border-default-200 bg-default-100 px-2 text-xs text-foreground outline-none focus:border-primary"
              />
              <Button size="sm" color="primary" variant="flat" className="h-8 min-w-0 px-2" onPress={saveContextTag}>
                保存
              </Button>
            </div>
          </div>
          <div className="my-1 h-px bg-default-200" />
          <button
            type="button"
            role="menuitem"
            onClick={editContextNote}
            className="flex w-full items-center rounded-medium px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-default-100"
          >
            编辑本日备忘
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!markHasContent(marks[contextMenu.key])}
            onClick={clearContextMark}
            className="flex w-full items-center rounded-medium px-2 py-1.5 text-left text-xs text-danger transition-colors hover:bg-danger-50 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-danger-50/10"
          >
            清除本日标记
          </button>
        </div>
      )}

      {hoverPreview && hoverMark && markHasContent(hoverMark) && (
        <div
          ref={hoverTooltipRef}
          role="tooltip"
          style={{ left: hoverPosRef.current.x, top: hoverPosRef.current.y }}
          className="pointer-events-none fixed z-50 flex w-[248px] animate-[calendar-pop_160ms_ease-out] flex-col gap-2 rounded-large border border-default-200 bg-content1/95 p-3 shadow-xl backdrop-blur-md"
        >
          {hoverMark.trip?.trim() && (
            <div>
              <span className={`inline-block rounded border px-1.5 py-0.5 text-[11px] font-medium ${tripToneClass(hoverMark.trip.trim())}`}>
                {hoverMark.trip.trim()}
              </span>
            </div>
          )}
          {hoverMark.tag?.trim() && (
            <div>
              <span className="inline-block rounded border border-default-200 bg-default-100 px-1.5 py-0.5 text-[11px] text-default-600">
                #{hoverMark.tag.trim()}
              </span>
            </div>
          )}
          {hoverMark.note?.trim() && (
            <p className="line-clamp-5 whitespace-pre-wrap text-xs leading-5 text-default-700 dark:text-default-300">
              {hoverMark.note.trim()}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
